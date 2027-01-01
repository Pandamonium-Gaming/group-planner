import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

test('daily fixture core rejects unsafe R2 destinations before writing a marker', async () => {
  const root = join(tmpdir(), `group-planner-recovery-${randomUUID().replaceAll('-', '')}`);
  const account = 'a'.repeat(32);
  const prefix = '11111111-1111-4111-8111-111111111111';
  const repository = `s3:https://${account}.r2.cloudflarestorage.com/synthetic-bucket/gp-daily-rehearsal-${prefix}/`;
  const env = {
    ...process.env, GP_R2_REHEARSAL: '1', GP_R2_TEST_ACCOUNT_ID: account,
    GP_R2_TEST_BUCKET: 'synthetic-bucket', GP_R2_TEST_ACCESS_KEY: 'synthetic-access',
    GP_R2_TEST_SECRET_KEY: 'synthetic-secret', FIXTURE_ROOT: root, FIXTURE_REPOSITORY: repository,
    APP_DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:5432/group_planner_rehearsal_validation',
    S3_ENDPOINT: 'http://127.0.0.1:3900', S3_REGION: 'garage', S3_BUCKET: 'group-icons',
    S3_ACCESS_KEY: 'synthetic', S3_SECRET_KEY: 'synthetic',
  };
  const core = pathToFileURL(resolve('scripts', 'daily-backup-fixture-core.mts')).href;
  const script = `const {runDailyBackupFixture}=await import(${JSON.stringify(core)});
    await runDailyBackupFixture(process.env.FIXTURE_ROOT, process.execPath, {
      RESTIC_REPOSITORY: process.env.FIXTURE_REPOSITORY, RESTIC_PASSWORD: 'synthetic',
      AWS_ACCESS_KEY_ID: 'synthetic-access', AWS_SECRET_ACCESS_KEY: 'synthetic-secret',
      AWS_DEFAULT_REGION: 'auto',
    }, 'r2-daily-last-success.json');`;
  await mkdir(root);
  try {
    const marker = join(root, 'r2-daily-last-success.json');
    await writeFile(marker, 'previous marker');
    for (const overrides of [
      { GP_R2_REHEARSAL: '0' },
      { FIXTURE_REPOSITORY: repository.replace('synthetic-bucket', 'another-bucket') },
      { FIXTURE_REPOSITORY: repository.replace('gp-daily-rehearsal-', 'other-') },
      { S3_ENDPOINT: 'http://192.0.2.1:3900' },
      { GP_R2_TEST_ACCESS_KEY: 'other-access' },
    ]) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script], {
        env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true,
      });
      if (result.error) throw result.error;
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /requires a disposable local source and fixture repository/);
      assert.equal(await readFile(marker, 'utf8'), 'previous marker');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
