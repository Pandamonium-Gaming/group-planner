import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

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
