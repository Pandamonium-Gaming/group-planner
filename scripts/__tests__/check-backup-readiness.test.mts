import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { readBackupManifest, verifyBackupFiles } from '../backup-manifest.mts';

test('backup file integrity streams a large dump without loading it into memory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'backup-integrity-'));
  const file = join(directory, 'database.dump');
  const chunk = Buffer.alloc(1024 * 1024);
  const size = 128 * chunk.length;
  const hash = createHash('sha256');
  for (let i = 0; i < 128; i++) hash.update(chunk);
  try {
    const handle = await open(file, 'wx');
    try {
      await handle.truncate(size);
    } finally {
      await handle.close();
    }
    const moduleUrl = pathToFileURL(resolve('scripts', 'backup-file-integrity.mts')).href;
    const code = `
      const { backupFileIntegrity } = await import(process.argv[1]);
      const before = process.memoryUsage().rss;
      const result = await backupFileIntegrity(process.argv[2]);
      console.log(JSON.stringify({ result, peakIncrease: process.resourceUsage().maxRSS * 1024 - before }));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, moduleUrl, file], {
      encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    const actual = JSON.parse(result.stdout) as { result: { bytes: number; sha256: string }; peakIncrease: number };
    assert.deepEqual(actual.result, { bytes: size, sha256: hash.digest('hex') });
    assert.ok(actual.peakIncrease < 80 * 1024 * 1024, `Peak memory increased by ${actual.peakIncrease} bytes`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('backup readiness rejects stale, corrupted, incomplete and low-capacity backups', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'backup-readiness-'));
  const bytes = Buffer.from('synthetic archive');
  const file = join(directory, 'database.dump');
  const manifestPath = join(directory, 'manifest.json');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const entries = ['globals.sql', 'database.dump', 'garage.tar'].map(name => ({ name, bytes: bytes.length, sha256: digest }));
  const env = {
    ...process.env, BACKUP_DIRECTORY: directory, BACKUP_CAPACITY_PATH: directory,
    BACKUP_MAX_AGE_SECONDS: '3600', BACKUP_MIN_FREE_BYTES: '1',
  };
  const run = (overrides: Record<string, string> = {}) => spawnSync(
    process.execPath, ['scripts/check-backup-readiness.mts'], {
      cwd: process.cwd(), env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true,
    },
  );
  const writeManifest = (completedAt: string, files = entries) =>
    writeFile(manifestPath, JSON.stringify({ format: 1, completedAt, files }));
  try {
    for (const entry of entries) await writeFile(join(directory, entry.name), bytes);
    await writeManifest(new Date().toISOString());
    const healthy = run();
    assert.equal(healthy.status, 0, healthy.stderr);
    assert.match(healthy.stdout, /Backup readiness passed/);
    assert.match(run({ BACKUP_MIN_FREE_BYTES: '999999999999999999999999' }).stderr, /below the configured minimum/);
    assert.match(run({ BACKUP_MAX_AGE_SECONDS: '0' }).stderr, /must be a positive integer/);
    await writeManifest(new Date(Date.now() - 3_600_001).toISOString());
    assert.match(run().stderr, /exceeds the configured maximum age/);
    const historical = await readBackupManifest(directory);
    await verifyBackupFiles(directory, historical.manifest);
    await writeManifest(new Date(Date.now() + 60_000).toISOString());
    assert.match(run().stderr, /completion time is invalid or in the future/);
    await writeManifest(new Date().toISOString(), [entries[0], entries[0]]);
    assert.match(run().stderr, /Invalid backup file entry/);
    await writeManifest(new Date().toISOString(), entries.slice(0, 2));
    assert.match(run().stderr, /missing a required artifact/);
    await writeManifest(new Date().toISOString());
    await writeFile(file, Buffer.from('Synthetic archive'));
    assert.match(run().stderr, /Backup integrity check failed/);
    await rm(file);
    assert.notEqual(run().status, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('online backup readiness requires the logical icon archive', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'online-backup-readiness-'));
  const bytes = Buffer.from('synthetic archive');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const names = ['globals.sql', 'database.dump', 'icons.json'];
  const files = names.map(name => ({ name, bytes: bytes.length, sha256: digest }));
  const env = {
    ...process.env, BACKUP_DIRECTORY: directory, BACKUP_CAPACITY_PATH: directory,
    BACKUP_MAX_AGE_SECONDS: '3600', BACKUP_MIN_FREE_BYTES: '1',
  };
  const run = () => spawnSync(process.execPath, ['scripts/check-backup-readiness.mts'], {
    cwd: process.cwd(), env, encoding: 'utf8', windowsHide: true,
  });
  try {
    for (const name of names) await writeFile(join(directory, name), bytes);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, completedAt: new Date().toISOString(), files,
    }));
    const legacy = run();
    assert.equal(legacy.status, 0);
    assert.match(legacy.stderr, /no snapshot time/);
    const completedAt = new Date().toISOString();
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: new Date(Date.now() - 3_600_001).toISOString(), completedAt, files,
    }));
    assert.match(run().stderr, /exceeds the configured maximum age/);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: new Date(Date.now() + 60_000).toISOString(), completedAt, files,
    }));
    assert.match(run().stderr, /capture time is invalid/);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: completedAt, completedAt, files,
    }));
    assert.equal(run().status, 0);
    const databaseMetadata = {
      name: 'fixture', owner: 'fixture_owner', acl: null,
      aclEntries: [{ grantee: null, grantor: 'fixture_owner', privilege: 'CONNECT', grantable: false }],
      settings: [{ role: null, values: ['statement_timeout=15s'] }],
    };
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: completedAt, completedAt, files, databaseMetadata,
    }));
    assert.deepEqual((await readBackupManifest(directory)).manifest.databaseMetadata, databaseMetadata);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: completedAt, completedAt, files,
      databaseMetadata: { ...databaseMetadata, settings: [{ role: null, values: [42] }] },
    }));
    assert.match(run().stderr, /Invalid backup database metadata/);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: completedAt, completedAt, files, databaseMetadata,
    }));
    await rm(join(directory, 'icons.json'));
    assert.notEqual(run().status, 0);
    await writeFile(join(directory, 'icons.json'), Buffer.from('tampered archive'));
    assert.match(run().stderr, /Backup integrity check failed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
