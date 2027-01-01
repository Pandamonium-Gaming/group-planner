import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { getPrisma } from '../src/server/data/prisma.ts';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from '../src/server/groups/icon-service.ts';
import { MAX_GROUP_ICON_BYTES } from '../src/server/groups/icon-validation.ts';
import { assertManifestsMatch, readTableManifest } from './rehearse-postgres.mts';
import { validateIconTransferDestination } from './icon-transfer-destination.mts';
import { archiveSnapshotIcon, exportLocalDatabaseBackup } from './online-backup-export.mts';
import { restoreBackupIcons } from './restore-backup-icons.mts';

type Fixture = {
  userId: string;
  groupId: string;
  version: string;
  manifest: Awaited<ReturnType<typeof readTableManifest>>;
};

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

async function backup(destination: string, afterSnapshot?: (client: Client) => Promise<void>) {
  await exportLocalDatabaseBackup({ destination, databaseUrl: database.href, storage: s3,
    bucket: 'group-icons', afterSnapshot });
}

async function restoreIcons() {
  const destination = validateIconTransferDestination(database.href, endpoint.href, 'group-icons', 'garage');
  const count = await restoreBackupIcons({ directory: root, destination, storage: s3 });
  console.log(`Restored ${count} snapshot icons to a fresh private Garage bucket.`);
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
    const old = await archiveSnapshotIcon(s3, 'group-icons', { groupId: fixture.groupId, version: fixture.version,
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
      const oversizedVersion = randomUUID();
      const oversizedKey = `${fixture.groupId}/icon/${oversizedVersion}`;
      const oversizedDirectory = `${root}-oversized`;
      await s3.send(new PutObjectCommand({ Bucket: 'group-icons', Key: oversizedKey,
        Body: Buffer.alloc(MAX_GROUP_ICON_BYTES + 1), ContentType: 'image/png' }));
      try {
        await prisma.groups.update({ where: { id: fixture.groupId },
          data: { group_icon_url: `/api/group/icons?group_id=${fixture.groupId}&v=${oversizedVersion}` } });
        await assert.rejects(backup(oversizedDirectory), /Snapshot icon exceeds the maximum size/);
        await assert.rejects(stat(join(oversizedDirectory, 'manifest.json')), { code: 'ENOENT' });
      } finally {
        await s3.send(new DeleteObjectCommand({ Bucket: 'group-icons', Key: oversizedKey }));
      }
    } finally {
      await prisma.groups.update({ where: { id: fixture.groupId }, data: { group_icon_url: current.group_icon_url } });
    }
    console.log('Online snapshot retained its old icon; missing, external and oversized icons failed without completing a backup.');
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
