import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { getPrisma } from '../src/server/data/prisma.ts';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from '../src/server/groups/icon-service.ts';
import { validateGroupIcon } from '../src/server/groups/icon-validation.ts';
import { assertManifestsMatch, readTableManifest } from './rehearse-postgres.mts';
import { assertIconObjectPrivate, validateIconTransferDestination } from './icon-transfer-destination.mts';

type IconReference = { groupId: string; version: string; key: string };
type ArchivedIcon = IconReference & { contentType: string; bytes: string; sha256: string };
type Fixture = {
  userId: string;
  groupId: string;
  version: string;
  manifest: Awaited<ReturnType<typeof readTableManifest>>;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const originalBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const replacementBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);

const databaseValue = process.env.APP_DATABASE_URL;
const endpointValue = process.env.S3_ENDPOINT;
const directory = process.env.GP_ONLINE_BACKUP_DIRECTORY;
const fixturePath = process.env.GP_RECOVERY_FIXTURE_PATH;
const accessKeyId = process.env.S3_ACCESS_KEY;
const secretAccessKey = process.env.S3_SECRET_KEY;
if (!databaseValue || !endpointValue || !directory || !accessKeyId || !secretAccessKey) {
  throw new Error('Disposable online recovery fixture settings are required');
}
const database = new URL(databaseValue);
const endpoint = new URL(endpointValue);
if (!['postgres:', 'postgresql:'].includes(database.protocol)
  || !['localhost', '127.0.0.1'].includes(database.hostname)
  || database.pathname !== '/group_planner_rehearsal_validation' || database.search || database.hash
  || endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
  || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
  || process.env.S3_BUCKET !== 'group-icons' || process.env.S3_REGION !== 'garage') {
  throw new Error('Online recovery fixtures require a loopback validation database and local Garage bucket');
}
process.env.APP_DATA_BACKEND = 'postgres';
const prisma = getPrisma();
const s3 = new S3Client({
  endpoint: endpoint.href, region: 'garage', forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
});
const root = resolve(directory);

function reference(groupId: string, url: string): IconReference {
  if (!uuid.test(groupId)) throw new Error('Snapshot contains an invalid group ID');
  const parsed = new URL(url, 'http://fixture.invalid');
  const version = parsed.searchParams.get('v');
  if (!version || !uuid.test(version)
    || url !== `/api/group/icons?group_id=${encodeURIComponent(groupId)}&v=${version}`) {
    throw new Error('Snapshot contains an unsupported icon reference');
  }
  return { groupId, version, key: `${groupId}/icon/${version}` };
}

async function references(client: Client): Promise<IconReference[]> {
  const result = await client.query<{ id: string; group_icon_url: string }>(
    'SELECT id, group_icon_url FROM public.groups WHERE group_icon_url IS NOT NULL ORDER BY id',
  );
  return result.rows.map(row => reference(row.id, row.group_icon_url));
}

function command(program: string, args: string[]) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^PG/i.test(key)) delete env[key];
  Object.assign(env, {
    PGHOST: database.hostname, PGPORT: database.port || '5432',
    PGUSER: decodeURIComponent(database.username), PGPASSWORD: decodeURIComponent(database.password),
    PGDATABASE: decodeURIComponent(database.pathname.slice(1)), PGSSLMODE: 'disable',
  });
  const result = spawnSync(program, args, { env, encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`${program} failed for the disposable database`);
}

async function archiveIcon(icon: IconReference): Promise<ArchivedIcon> {
  const object = await s3.send(new GetObjectCommand({ Bucket: 'group-icons', Key: icon.key }));
  if (!object.Body || !object.ContentType) throw new Error('Snapshot icon has no body or content type');
  const bytes = Buffer.from(await object.Body.transformToByteArray());
  validateGroupIcon(bytes, object.ContentType);
  return { ...icon, contentType: object.ContentType, bytes: bytes.toString('base64'), sha256: sha256(bytes) };
}

async function backup(destination: string, afterSnapshot?: (client: Client) => Promise<void>) {
  await mkdir(destination, { mode: 0o700 });
  const client = new Client({ connectionString: database.href });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshotRow = (await client.query<{ snapshot: string; captured_at: Date }>(
      'SELECT pg_export_snapshot() AS snapshot, transaction_timestamp() AS captured_at',
    )).rows[0];
    const snapshot = snapshotRow.snapshot;
    if (!/^[0-9a-f-]+$/i.test(snapshot)) throw new Error('Invalid exported PostgreSQL snapshot');
    if (!(snapshotRow.captured_at instanceof Date) || !Number.isFinite(snapshotRow.captured_at.getTime())) {
      throw new Error('Invalid snapshot transaction time');
    }
    const icons = await references(client);
    if (afterSnapshot) await afterSnapshot(client);
    command('pg_dumpall', ['--globals-only', '--no-role-passwords', '--file', join(destination, 'globals.sql')]);
    command('pg_dump', [
      '--format=custom', `--snapshot=${snapshot}`, '--file', join(destination, 'database.dump'),
    ]);
    const objects: ArchivedIcon[] = [];
    for (const icon of icons) objects.push(await archiveIcon(icon));
    await writeFile(join(destination, 'icons.json'), JSON.stringify({ format: 1, objects }), { flag: 'wx', mode: 0o600 });
    await client.query('COMMIT');

    const files = [];
    for (const name of ['globals.sql', 'database.dump', 'icons.json']) {
      const bytes = await readFile(join(destination, name));
      files.push({ name, bytes: bytes.length, sha256: sha256(bytes) });
    }
    await writeFile(join(destination, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: snapshotRow.captured_at.toISOString(), completedAt: new Date().toISOString(), files,
    }), { flag: 'wx', mode: 0o600 });
  } finally {
    await client.end();
  }
}

async function restoreIcons() {
  const check = spawnSync(process.execPath, [resolve('scripts', 'check-backup-readiness.mts')], {
    env: { ...process.env, BACKUP_DIRECTORY: root, BACKUP_CAPACITY_PATH: root,
      BACKUP_MAX_AGE_SECONDS: '3600', BACKUP_MIN_FREE_BYTES: '1' },
    encoding: 'utf8', windowsHide: true,
  });
  if (check.error || check.status !== 0) throw new Error('Online backup integrity verification failed');
  const archive = JSON.parse(await readFile(join(root, 'icons.json'), 'utf8')) as {
    format: number; objects: ArchivedIcon[];
  };
  if (archive.format !== 1 || !Array.isArray(archive.objects)) throw new Error('Invalid online icon archive');
  const client = new Client({ connectionString: database.href });
  await client.connect();
  let expected: IconReference[];
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expected = await references(client);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
  if (archive.objects.length !== expected.length) throw new Error('Icon archive inventory differs from restored database');
  const entries = archive.objects.map((entry, index) => {
    const wanted = expected[index];
    if (!entry || entry.groupId !== wanted.groupId || entry.version !== wanted.version || entry.key !== wanted.key
      || typeof entry.bytes !== 'string' || typeof entry.contentType !== 'string'
      || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new Error('Invalid online icon archive entry');
    }
    const bytes = Buffer.from(entry.bytes, 'base64');
    if (bytes.toString('base64') !== entry.bytes || sha256(bytes) !== entry.sha256) {
      throw new Error('Online icon archive content differs from its manifest');
    }
    validateGroupIcon(bytes, entry.contentType);
    return { ...entry, body: bytes };
  });
  const inventory = await s3.send(new ListObjectsV2Command({ Bucket: 'group-icons', MaxKeys: 1 }));
  if (inventory.Contents?.length || inventory.IsTruncated) throw new Error('Restore bucket must be empty');
  const destination = validateIconTransferDestination(database.href, endpoint.href, 'group-icons', 'garage');
  const probe = `rehearsal-privacy-${randomUUID()}`;
  try {
    await s3.send(new PutObjectCommand({ Bucket: 'group-icons', Key: probe, Body: 'synthetic privacy probe' }));
    await assertIconObjectPrivate(destination, probe);
  } finally {
    await s3.send(new DeleteObjectCommand({ Bucket: 'group-icons', Key: probe }));
  }
  for (const entry of entries) {
    await s3.send(new PutObjectCommand({
      Bucket: 'group-icons', Key: entry.key, Body: entry.body, ContentType: entry.contentType,
    }));
    const restored = await getStandaloneGroupIcon(entry.groupId, entry.version);
    assert.deepEqual(restored, { body: entry.body, contentType: entry.contentType });
    await assertIconObjectPrivate(destination, entry.key);
  }
  console.log(`Restored ${entries.length} snapshot icons to a fresh private Garage bucket.`);
}

try {
  if (process.argv[2] === 'exercise') {
    if (!fixturePath) throw new Error('Concurrent fixture requires GP_RECOVERY_FIXTURE_PATH');
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as Fixture;
    await backup(root, async client => {
      assertManifestsMatch(fixture.manifest, await readTableManifest(client));
      const saved = await putStandaloneGroupIcon(fixture.userId, fixture.groupId, replacementBytes, 'image/png');
      const version = new URL(saved.url, 'http://fixture.invalid').searchParams.get('v');
      assert.ok(version && version !== fixture.version);
      assert.deepEqual((await getStandaloneGroupIcon(fixture.groupId, version)).body, replacementBytes);
    });
    const old = await archiveIcon({ groupId: fixture.groupId, version: fixture.version,
      key: `${fixture.groupId}/icon/${fixture.version}` });
    assert.deepEqual(Buffer.from(old.bytes, 'base64'), originalBytes);

    const current = await prisma.groups.findUniqueOrThrow({
      where: { id: fixture.groupId }, select: { group_icon_url: true },
    });
    const missing = `/api/group/icons?group_id=${fixture.groupId}&v=${randomUUID()}`;
    const missingDirectory = `${root}-missing`;
    await prisma.groups.update({ where: { id: fixture.groupId }, data: { group_icon_url: missing } });
    try {
      await assert.rejects(backup(missingDirectory), error =>
        typeof error === 'object' && error !== null && '$metadata' in error
        && typeof error.$metadata === 'object' && error.$metadata !== null
        && 'httpStatusCode' in error.$metadata && error.$metadata.httpStatusCode === 404);
      await assert.rejects(stat(join(missingDirectory, 'manifest.json')), { code: 'ENOENT' });
      await prisma.groups.update({ where: { id: fixture.groupId },
        data: { group_icon_url: 'https://external.example/icon.png' } });
      const externalDirectory = `${root}-external`;
      await assert.rejects(backup(externalDirectory), /unsupported icon reference/);
      await assert.rejects(stat(join(externalDirectory, 'manifest.json')), { code: 'ENOENT' });
    } finally {
      await prisma.groups.update({ where: { id: fixture.groupId }, data: { group_icon_url: current.group_icon_url } });
    }
    console.log('Online snapshot retained its old icon during a concurrent replacement; missing and external icons failed without completing a backup.');
  } else if (process.argv[2] === 'export') {
    await backup(root);
    console.log('Local online snapshot backup completed.');
  } else if (process.argv[2] === 'restore') {
    await restoreIcons();
  } else {
    throw new Error('Usage: rehearse-online-garage-fixture.mts exercise|export|restore');
  }
} finally {
  s3.destroy();
  await prisma.$disconnect();
}
