import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { backupCommand } from '../verified-backup.mts';

test('fixture upload reports only a sanitized wrong-password diagnostic', () => {
  for (const stream of ['stdout', 'stderr']) {
    for (const diagnostic of ['wrong password', 'no key found']) {
      const script = `process.${stream}.write(${JSON.stringify(`synthetic-secret ${diagnostic} private-output`)}); process.exit(1)`;
      assert.throws(() => backupCommand(process.execPath, ['-e', script], process.env, 'Restic fixture upload'), error => {
        assert.equal(String(error), 'Error: Restic fixture upload failed (exit 1; wrong password or no key found)');
        return true;
      });
      assert.throws(() => backupCommand(process.execPath, ['-e', script], process.env, 'Restic backup upload'), error => {
        assert.equal(String(error), 'Error: Restic backup upload failed (exit 1)');
        return true;
      });
    }
  }
  assert.throws(() => backupCommand(process.execPath,
    ['-e', "process.stderr.write('synthetic-secret private-output'); process.exit(2)"],
    process.env, 'Restic fixture upload'), error => {
    assert.equal(String(error), 'Error: Restic fixture upload failed (exit 2)');
    return true;
  });
});

test('fixture upload recognizes a real local Restic wrong-password failure', {
  skip: !process.env.GP_TEST_RESTIC_BINARY,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'restic-password-fixture-'));
  const binary = process.env.GP_TEST_RESTIC_BINARY!;
  const env = {
    PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, TEMP: process.env.TEMP, TMP: process.env.TMP,
    NODE_ENV: 'test' as const, RESTIC_REPOSITORY: join(directory, 'repository'), RESTIC_PASSWORD: 'synthetic-correct',
  };
  try {
    await writeFile(join(directory, 'fixture.txt'), 'synthetic fixture');
    const init = spawnSync(binary, ['--no-cache', 'init'], { env, encoding: 'utf8', windowsHide: true });
    if (init.error) throw init.error;
    assert.equal(init.status, 0, init.stderr);
    assert.throws(() => backupCommand(binary, ['--no-cache', 'backup', join(directory, 'fixture.txt')],
      { ...env, RESTIC_PASSWORD: 'synthetic-wrong' }, 'Restic fixture upload'), error => {
      assert.match(String(error), /^Error: Restic fixture upload failed \(exit \d+; wrong password or no key found\)$/);
      return true;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('daily backup refuses non-fixture destinations and overlapping runs without publishing success', async () => {
  const root = join(tmpdir(), `group-planner-recovery-${randomUUID().replaceAll('-', '')}`);
  const marker = join(root, 'daily-last-success.json');
  const lock = join(root, 'daily-run.lock');
  const previous = '{"verifiedAt":"previous"}';
  const prefix = `daily-${'a'.repeat(32)}`;
  const env = {
    ...process.env, GP_DAILY_FIXTURE_ROOT: root, GP_RESTIC_REHEARSAL_BINARY: process.execPath,
    GP_DAILY_FIXTURE_REPOSITORY: `s3:http://127.0.0.1:3900/backup-fixtures/${prefix}`,
    GP_DAILY_FIXTURE_PASSWORD: 'synthetic', GP_DAILY_FIXTURE_ACCESS_KEY: 'synthetic',
    GP_DAILY_FIXTURE_SECRET_KEY: 'synthetic', APP_DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:5432/group_planner_rehearsal_validation',
    S3_ENDPOINT: 'http://127.0.0.1:3900', S3_REGION: 'garage', S3_BUCKET: 'group-icons',
    S3_ACCESS_KEY: 'synthetic', S3_SECRET_KEY: 'synthetic',
  };
  const run = (action: string, overrides: Record<string, string> = {}) => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts', 'rehearse-daily-backup.mts'), action], {
      env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true,
    });
    if (result.error) throw result.error;
    return result;
  };
  await mkdir(root);
  try {
    await writeFile(marker, previous);
    for (const action of ['backup', 'recover', 'plan-retention', 'prune-retention']) {
      for (const repository of [
        `s3:http://192.0.2.1:3900/backup-fixtures/${prefix}`,
        's3:http://127.0.0.1:3900/backup-fixtures/not-a-daily-fixture',
      ]) {
        const result = run(action, { GP_DAILY_FIXTURE_REPOSITORY: repository });
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /requires the disposable loopback database and Garage fixture repository/);
        assert.equal(await readFile(marker, 'utf8'), previous);
      }
    }
    await writeFile(lock, 'existing run');
    for (const action of ['backup', 'recover', 'plan-retention', 'prune-retention']) {
      const overlapping = run(action);
      assert.notEqual(overlapping.status, 0);
      assert.match(overlapping.stderr, /EEXIST/);
      assert.equal(await readFile(marker, 'utf8'), previous);
      assert.equal(await readFile(lock, 'utf8'), 'existing run');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
