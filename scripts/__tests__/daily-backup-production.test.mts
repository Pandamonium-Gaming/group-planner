import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { S3Client } from '@aws-sdk/client-s3';
import { exportLocalDatabaseBackup } from '../online-backup-export.mts';

test('database export rejects nonlocal or malformed sources without exposing credentials', async () => {
  const storage = new S3Client({ region: 'garage' });
  try {
    for (const databaseUrl of [
      'postgresql://fixture:synthetic-secret@192.0.2.1:5432/fixture',
      'postgresql://fixture:synthetic-secret@127.0.0.1:5432/fixture?sslmode=disable',
      'not-a-url-synthetic-secret',
    ]) {
      await assert.rejects(exportLocalDatabaseBackup({
        destination: 'unused', databaseUrl, storage, bucket: 'group-icons',
      }), error => {
        assert.doesNotMatch(String(error), /synthetic-secret/);
        return true;
      });
    }
  } finally {
    storage.destroy();
  }
});

test('production backup rejects unsafe destinations without exposing credentials or writing markers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'production-backup-config-'));
  const env = {
    ...process.env,
    GP_BACKUP_STATE_DIR: root,
    GP_BACKUP_RESTIC_BINARY: process.execPath,
    GP_BACKUP_REPOSITORY: `s3:https://${'a'.repeat(32)}.r2.cloudflarestorage.com/example-bucket/backups`,
    GP_BACKUP_RESTIC_PASSWORD: 'synthetic-password',
    GP_BACKUP_R2_ACCESS_KEY: 'synthetic-access',
    GP_BACKUP_R2_SECRET_KEY: 'synthetic-secret',
    GP_BACKUP_MIN_FREE_BYTES: '1',
    APP_DATABASE_URL: 'postgresql://fixture:synthetic-db@127.0.0.1:5432/fixture',
    S3_ENDPOINT: 'http://127.0.0.1:3900',
    S3_REGION: 'garage',
    S3_BUCKET: 'group-icons',
    S3_ACCESS_KEY: 'synthetic-source',
    S3_SECRET_KEY: 'synthetic-source-secret',
  };
  try {
    for (const overrides of [
      { GP_BACKUP_REPOSITORY: 's3:http://127.0.0.1:3900/fixture/backups' },
      { GP_BACKUP_REPOSITORY: `s3:https://${'a'.repeat(32)}.r2.cloudflarestorage.com/example-bucket` },
      { GP_BACKUP_REPOSITORY: `s3:https://user:synthetic-secret@${'a'.repeat(32)}.r2.cloudflarestorage.com/example-bucket/backups` },
      { S3_ENDPOINT: 'http://192.0.2.1:3900' },
      { S3_BUCKET: 'other-bucket' },
      { GP_BACKUP_MIN_FREE_BYTES: '0' },
    ]) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts', 'daily-backup.mts')], {
        env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true,
      });

      if (result.error) throw result.error;
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Invalid backup configuration|dedicated R2 repository prefix|local Garage bucket/);
      assert.doesNotMatch(result.stderr, /synthetic-(?:password|secret|db|source)/);
      assert.deepEqual(await readdir(root), []);
    }
    const prune = spawnSync(process.execPath, [
      '--import', 'tsx', resolve('scripts', 'daily-backup.mts'), 'prune-retention',
    ], { env: { ...env, GP_BACKUP_MAINTENANCE_CONFIRMED: '' }, encoding: 'utf8', windowsHide: true });
    if (prune.error) throw prune.error;
    assert.notEqual(prune.status, 0);
    assert.match(prune.stderr, /exclusive maintenance window confirmation/);
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('icon recovery refuses unconfirmed or non-isolated destinations', async () => {
  const env = {
    ...process.env, GP_RECOVERY_CONFIRM_ISOLATED: '1',
    RECOVERY_DATABASE_URL: 'postgresql://fixture:synthetic-secret@127.0.0.1:5432/group_planner_recovery',
    RECOVERY_S3_ENDPOINT: 'http://127.0.0.1:3900',
    RECOVERY_S3_ACCESS_KEY: 'synthetic-access', RECOVERY_S3_SECRET_KEY: 'synthetic-secret',
  };
  for (const overrides of [
    { GP_RECOVERY_CONFIRM_ISOLATED: '' },
    { RECOVERY_DATABASE_URL: 'postgresql://fixture:synthetic-secret@127.0.0.1:5432/group_planner' },
    { RECOVERY_DATABASE_URL: 'postgresql://fixture:synthetic-secret@192.0.2.1:5432/group_planner_recovery' },
    { RECOVERY_S3_ENDPOINT: 'http://192.0.2.1:3900' },
  ]) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts', 'restore-recovered-icons.mts')], {
      env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true,
    });
    if (result.error) throw result.error;
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /explicitly confirmed isolated destination|local recovery database/);
    assert.doesNotMatch(result.stderr, /synthetic-secret/);
  }
});
