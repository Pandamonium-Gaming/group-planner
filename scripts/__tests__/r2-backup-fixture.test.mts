import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('R2 rehearsal refuses non-fixture inputs before modifying a success marker', async () => {
  const root = join(tmpdir(), `group-planner-recovery-${randomUUID().replaceAll('-', '')}`);
  const marker = join(root, 'daily-last-success.json');
  const env = {
    ...process.env, GP_R2_REHEARSAL: '1', GP_DAILY_FIXTURE_ROOT: root,
    GP_RESTIC_REHEARSAL_BINARY: process.execPath, GP_R2_TEST_ACCOUNT_ID: 'a'.repeat(32),
    GP_R2_TEST_BUCKET: 'synthetic-bucket', GP_R2_TEST_ACCESS_KEY: 'b'.repeat(32),
    GP_R2_TEST_SECRET_KEY: 'c'.repeat(64),
    APP_DATABASE_URL: 'postgresql://fixture:fixture@127.0.0.1:5432/group_planner_rehearsal_validation',
    S3_ENDPOINT: 'http://127.0.0.1:3900', S3_REGION: 'garage', S3_BUCKET: 'group-icons',
  };
  await mkdir(root);
  try {
    await writeFile(marker, 'previous marker');
    for (const overrides of [
      { GP_R2_REHEARSAL: '0' },
      { APP_DATABASE_URL: 'postgresql://fixture:fixture@192.0.2.1:5432/group_planner_rehearsal_validation' },
      { S3_ENDPOINT: 'http://192.0.2.1:3900' },
      { GP_R2_TEST_ACCOUNT_ID: 'invalid' },
      { GP_R2_TEST_BUCKET: 'bad/bucket' },
    ]) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts', 'rehearse-r2-backup-fixture.mts')], {
        env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true,
      });
      if (result.error) throw result.error;
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /requires explicit test credentials and disposable local fixtures/);
      assert.equal(await readFile(marker, 'utf8'), 'previous marker');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
