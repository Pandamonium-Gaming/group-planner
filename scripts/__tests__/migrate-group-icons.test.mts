import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import test, { mock } from 'node:test';
import { beginIconTransferBundle, readIconTransferBundle } from '../icon-transfer-bundle.mts';
import { validateIconTransferTarget } from '../transfer-group-icons.mts';
import { assertIconObjectPrivate, iconTransferApproval, validateIconTransferDestination } from '../icon-transfer-destination.mts';
import {
  legacyIconObjectPath,
  migrateIconCandidate,
  validateIconMigrationSource,
  validateIconMigrationStorageEndpoint,
  validateIconMigrationTarget,
} from '../migrate-group-icons.mts';

const source = validateIconMigrationSource(
  'https://uphtjyfuuhhekvwtzgon.supabase.co',
  'development',
);

test('allows only local working databases and excludes the production mirror', () => {
  assert.equal(validateIconMigrationTarget('postgresql://[::1]:5432/group_planner').hostname, '[::1]');
  assert.equal(validateIconMigrationTarget('postgresql://postgres:postgres@127.0.0.1:5432/group_planner').hostname, '127.0.0.1');
  assert.equal(validateIconMigrationTarget('postgresql://postgres:postgres@db:5432/group_planner').hostname, 'db');
  assert.equal(validateIconMigrationTarget('postgresql://localhost:5432/group_planner_production_rehearsal_validation').pathname,
    '/group_planner_production_rehearsal_validation');
  assert.equal(validateIconMigrationTarget('postgresql://localhost:5432/group_planner_production_snapshot_working').pathname,
    '/group_planner_production_snapshot_working');
  for (const invalid of [
    'postgresql://user:password@production.example/group_planner',
    'postgresql://postgres:postgres@127.0.0.1:5432/group_planner_production_mirror',
    'postgresql://localhost:5432/group_planner_production_snapshot_validation',
    'postgresql://postgres:postgres@127.0.0.1:5432/postgres',
    'postgresql://postgres:postgres@127.0.0.1:5432/group_planner?sslmode=require',
    'https://127.0.0.1/group_planner',
  ]) assert.throws(() => validateIconMigrationTarget(invalid));
});

test('allows only local object-storage endpoints for migration writes', () => {
  for (const endpoint of ['http://127.0.0.1:9000', 'http://localhost:9000', 'http://[::1]:9000', 'http://garage:3900']) {
    assert.ok(validateIconMigrationStorageEndpoint(endpoint));
  }
  for (const endpoint of [
    'https://storage.example.com',
    'http://minio:9000',
    'http://minio.example.com',
    'http://localhost:9000/other',
    'http://localhost:9000?target=remote',
    'http://user:password@localhost:9000',
    'file://localhost',
  ]) assert.throws(() => validateIconMigrationStorageEndpoint(endpoint));
});

test('limits bundle imports to the disposable validation database', () => {
  assert.equal(validateIconTransferTarget('postgresql://localhost:5432/group_planner_rehearsal_validation').pathname,
    '/group_planner_rehearsal_validation');
  assert.equal(validateIconTransferTarget('postgresql://localhost:5432/group_planner_icon_transfer_validation').pathname,
    '/group_planner_icon_transfer_validation');
  assert.equal(validateIconTransferTarget('postgresql://localhost:5432/group_planner_production_rehearsal_validation').pathname,
    '/group_planner_production_rehearsal_validation');
  assert.equal(validateIconTransferTarget('postgresql://localhost:5432/group_planner_production_snapshot_working').pathname,
    '/group_planner_production_snapshot_working');
  for (const target of [
    'postgresql://localhost:5432/group_planner',
    'postgresql://localhost:5432/group_planner_production_mirror',
    'postgresql://localhost:5432/group_planner_production_snapshot_validation',
    'postgresql://production.example/group_planner_rehearsal_validation',
  ]) assert.throws(() => validateIconTransferTarget(target));
});

test('requires isolated local pairs or TLS-protected non-Supabase destinations', () => {
  const local = 'postgresql://postgres:password@localhost:55439/group_planner_rehearsal_validation';
  const remote = 'postgresql://operator:password@database.example.net/planner?sslmode=verify-full';
  const storage = 'https://storage.example.net';
  assert.equal(validateIconTransferDestination(local, 'http://localhost:3900', 'icons', 'garage').remote, false);
  assert.equal(validateIconTransferDestination(remote, storage, 'icons', 'region-1').remote, true);
  for (const [database, endpoint] of [
    [remote.replace('verify-full', 'require'), storage],
    [`${remote}&host=other.example`, storage],
    [remote.replace('database.example.net', 'db.yrwgqjjwmsryhyvybyqe.supabase.co'), storage],
    [remote.replace('database.example.net', 'aws-0.pooler.supabase.com'), storage],
    [remote, 'http://storage.example.net'],
    [remote, 'http://localhost:3900'],
    [local, storage],
    [local.replace('group_planner_rehearsal_validation', 'group_planner_production_snapshot_validation'), 'http://localhost:3900'],
  ]) assert.throws(() => validateIconTransferDestination(database, endpoint, 'icons', 'region-1'));
  assert.throws(() => validateIconTransferDestination(remote, `${storage}/path`, 'icons', 'region-1'));
  assert.throws(() => validateIconTransferDestination(remote, storage, 'icons', ''));
  assert.throws(() => validateIconTransferDestination(remote, storage, '..', 'region-1'));
  assert.throws(() => validateIconTransferDestination(remote, storage, 'icons?other', 'region-1'));
});

test('binds destination approval to bundle and destination without including passwords', () => {
  const db = 'postgresql://operator:password@database.example.net/planner?sslmode=verify-full';
  const dest = validateIconTransferDestination(db, 'https://storage.example.net', 'icons', 'region-1');
  const manifest = {
    formatVersion: 1 as const, sourceProject: 'development',
    sourceUrl: 'https://uphtjyfuuhhekvwtzgon.supabase.co', sourceBucket: 'icons',
    createdAt: '2026-01-01T00:00:00.000Z', entries: [], unchanged: [],
  };
  const approval = iconTransferApproval(dest, manifest);
  assert.match(approval, /^[0-9a-f]{64}$/);
  assert.equal(approval, iconTransferApproval({ ...dest, databaseUrl: db.replace('password', 'different-secret') }, manifest));
  assert.notEqual(approval, iconTransferApproval({ ...dest, bucket: 'other' }, manifest));
  assert.notEqual(approval, iconTransferApproval(dest, { ...manifest, createdAt: '2026-02-01T00:00:00.000Z' }));
});

test('requires an explicit anonymous denial before accepting stored objects', async () => {
  const destination = validateIconTransferDestination(
    'postgresql://postgres:password@localhost:55439/group_planner_rehearsal_validation',
    'http://localhost:3900', 'icons', 'garage',
  );
  const fetchMock = mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  try {
    await assertIconObjectPrivate(destination, 'group/icon/version');
    fetchMock.mock.mockImplementation(async () => new Response(null, { status: 200 }));
    await assert.rejects(assertIconObjectPrivate(destination, 'group/icon/version'), /HTTP 200/);
    fetchMock.mock.mockImplementation(async () => new Response(null, { status: 404 }));
    await assert.rejects(assertIconObjectPrivate(destination, 'group/icon/version'), /HTTP 404/);
  } finally { fetchMock.mock.restore(); }
});

test('requires source project selection to match its exact Supabase URL', () => {
  assert.equal(validateIconMigrationSource(
    'https://yrwgqjjwmsryhyvybyqe.supabase.co',
    'production',
  ).hostname, 'yrwgqjjwmsryhyvybyqe.supabase.co');
  assert.throws(() => validateIconMigrationSource(
    'https://yrwgqjjwmsryhyvybyqe.supabase.co',
    'development',
  ));
  assert.throws(() => validateIconMigrationSource(
    'https://example.com',
    'production',
  ));
});

test('example configuration selects a source accepted by the migration guard', () => {
  const example = readFileSync(new URL('../../.env.icon-migration.example', import.meta.url), 'utf8');
  const project = /^ICON_MIGRATION_SOURCE=(.+)$/m.exec(example)?.[1]?.trim();
  const sourceUrl = /^ICON_MIGRATION_SUPABASE_URL=(.+)$/m.exec(example)?.[1]?.trim();
  assert.ok(project && sourceUrl, 'Example must configure both the source project and its URL');
  assert.doesNotThrow(() => validateIconMigrationSource(sourceUrl, project));
});

test('extracts valid legacy icon paths and ignores non-source URLs', () => {
  assert.equal(legacyIconObjectPath(
    'https://uphtjyfuuhhekvwtzgon.supabase.co/storage/v1/object/public/aoc-guild-icons/group/icon/file%20name.png',
    source,
    'aoc-guild-icons',
  ), 'group/icon/file name.png');
  assert.equal(legacyIconObjectPath('https://cdn.example/icon.png', source, 'aoc-guild-icons'), null);
});

test('rejects source URLs with unexpected buckets or traversal paths', () => {
  assert.throws(() => legacyIconObjectPath(
    'https://uphtjyfuuhhekvwtzgon.supabase.co/storage/v1/object/public/other/group/icon.png',
    source,
    'aoc-guild-icons',
  ));
  assert.throws(() => legacyIconObjectPath(
    'https://uphtjyfuuhhekvwtzgon.supabase.co/storage/v1/object/public/aoc-guild-icons/group/%2e%2e%2ficon.png',
    source,
    'aoc-guild-icons',
  ));
});

test('skips already migrated relative icon URLs when resuming a partial copy', () => {
  assert.equal(legacyIconObjectPath(
    '/api/group/icons?group_id=11111111-1111-4111-8111-111111111111&v=22222222-2222-4222-8222-222222222222',
    source,
    'aoc-guild-icons',
  ), null);
});

test('retains the uploaded object when the database update outcome is unknown', async () => {
  const candidate = { id: 'group', oldUrl: 'old', objectPath: 'old-icon' };
  let uploadedKey = '';
  let newUrl = '';
  const removed: string[] = [];
  const log = mock.method(console, 'error', () => {});
  try {
    await assert.rejects(migrateIconCandidate(candidate, {
      upload: async key => { uploadedKey = key; },
      update: async (_candidate, url) => { newUrl = url; throw new Error('Connection lost after update'); },
      remove: async key => { removed.push(key); },
    }), /Connection lost after update/);
    assert.match(uploadedKey, /^group\/icon\/[0-9a-f-]+$/);
    assert.equal(new URL(newUrl, 'http://localhost').searchParams.get('v'), uploadedKey.split('/')[2]);
    assert.deepEqual(removed, []);
    assert.match(String(log.mock.calls[0].arguments[0]), /outcome is unknown/);
    assert.match(String(log.mock.calls[0].arguments[0]), new RegExp(uploadedKey));
  } finally { log.mock.restore(); }
});

test('removes the uploaded object when a conditional database update changes no rows', async () => {
  let uploadedKey = '';
  const removed: string[] = [];
  await assert.rejects(migrateIconCandidate({ id: 'group', oldUrl: 'old', objectPath: 'old-icon' }, {
    upload: async key => { uploadedKey = key; },
    update: async () => 0,
    remove: async key => { removed.push(key); },
  }), /Group icon changed during migration/);
  assert.deepEqual(removed, [uploadedKey]);
});

test('keeps the uploaded object when its database reference is saved', async () => {
  let uploadedKey = '';
  let newUrl = '';
  const removed: string[] = [];
  await migrateIconCandidate({ id: 'group', oldUrl: 'old', objectPath: 'old-icon' }, {
    upload: async key => { uploadedKey = key; },
    update: async (_candidate, url) => { newUrl = url; return 1; },
    remove: async key => { removed.push(key); },
  });
  assert.equal(new URL(newUrl, 'http://localhost').searchParams.get('v'), uploadedKey.split('/')[2]);
  assert.deepEqual(removed, []);
});

test('writes private transfer bundles without storing source icon URLs and verifies object checksums', async () => {
  const protectedRoot = resolve('.backups');
  const directory = resolve(protectedRoot, `icon-transfer-test-${randomUUID()}`);
  const groupId = randomUUID();
  const version = randomUUID();
  const sourceUrl = 'https://uphtjyfuuhhekvwtzgon.supabase.co';
  const oldUrl = 'https://uphtjyfuuhhekvwtzgon.supabase.co/storage/v1/object/public/aoc-guild-icons/group/icon.png?secret=private';
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const bundle = await beginIconTransferBundle(directory, protectedRoot);
  try {
    await bundle.addObject({
      groupId, oldUrl, sourceObjectPath: 'group/icon.png', version,
      contentType: 'image/png', bytes,
    });
    await bundle.finish({
      sourceProject: 'development', sourceUrl, sourceBucket: 'aoc-guild-icons',
      unchanged: [],
    });
    const restored = await readIconTransferBundle(directory);
    assert.deepEqual(restored.entries.get(groupId), bytes);
    const manifestBytes = await readFile(resolve(directory, 'manifest.json'), 'utf8');
    assert.equal(manifestBytes.includes(oldUrl), false);
    assert.equal(manifestBytes.includes('secret=private'), false);

    await writeFile(resolve(directory, 'objects', restored.manifest.entries[0].fileName), Buffer.from('tampered'));
    await assert.rejects(readIconTransferBundle(directory), /invalid file type or size|checksum verification/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('rejects bundle destinations outside the protected backup directory', async () => {
  await assert.rejects(
    beginIconTransferBundle(resolve('temp-icon-transfer-outside'), resolve('.backups')),
    /must be written under the protected backup directory/,
  );
});
