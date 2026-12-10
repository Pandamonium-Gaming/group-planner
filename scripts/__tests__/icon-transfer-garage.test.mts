import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import pg from 'pg';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { getStandaloneGroupIcon } from '../../src/server/groups/icon-service.ts';
import { beginIconTransferBundle, readIconTransferBundle } from '../icon-transfer-bundle.mts';

test('imports and resumes a checksummed icon bundle through PostgreSQL and local Garage', {
  skip: process.env.GP_GARAGE_TESTS !== '1',
}, async () => {
  const databaseUrl = process.env.GP_STANDALONE_TEST_DATABASE_URL;
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
  assert.ok(databaseUrl && S3_ENDPOINT && S3_REGION && S3_BUCKET && S3_ACCESS_KEY && S3_SECRET_KEY);
  const databaseTarget = new URL(databaseUrl);
  assert.ok(['127.0.0.1', 'localhost'].includes(databaseTarget.hostname));
  assert.equal(databaseTarget.pathname, '/group_planner_rehearsal_validation');
  const endpoint = new URL(S3_ENDPOINT);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname));
  assert.equal(S3_BUCKET, 'group-icons');

  const previousDatabaseUrl = process.env.APP_DATABASE_URL;
  const previousBackend = process.env.APP_DATA_BACKEND;
  process.env.APP_DATABASE_URL = databaseTarget.href;
  process.env.APP_DATA_BACKEND = 'postgres';
  const database = getPrisma();
  const objectStore = new S3Client({
    endpoint: endpoint.href, region: S3_REGION, forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
  });
  const userId = randomUUID();
  const groupId = randomUUID();
  const version = randomUUID();
  const bundlePath = resolve('.backups', `icon-transfer-e2e-${randomUUID()}`);
  const objectKey = `${groupId}/icon/${version}`;
  const oldUrl = 'https://uphtjyfuuhhekvwtzgon.supabase.co/storage/v1/object/public/aoc-guild-icons/test/old.png';
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

  try {
    await database.public_users.create({
      data: {
        id: userId,
        discord_id: BigInt(`0x${randomBytes(8).toString('hex')}`).toString(),
        display_name: 'Icon transfer fixture',
      },
    });
    await database.groups.create({
      data: {
        id: groupId, name: 'Icon transfer fixture', slug: `icon-transfer-${groupId}`,
        created_by: userId, group_icon_url: oldUrl,
      },
    });
    const writer = await beginIconTransferBundle(bundlePath, resolve('.backups'));
    await writer.addObject({
      groupId, oldUrl, sourceObjectPath: 'test/old.png', version,
      contentType: 'image/png', bytes: png,
    });
    await writer.finish({
      sourceProject: 'development',
      sourceUrl: 'https://uphtjyfuuhhekvwtzgon.supabase.co',
      sourceBucket: 'aoc-guild-icons',
      unchanged: [],
    });
    const { manifest } = await readIconTransferBundle(bundlePath);
    const environment = {
      ...process.env,
      ICON_TRANSFER_DATABASE_URL: databaseTarget.href,
      APP_DATABASE_URL: databaseTarget.href,
      APP_DATA_BACKEND: 'postgres',
      GROUP_ICON_MIGRATION_TARGET: 'local',
    };
    const script = resolve('scripts', 'transfer-group-icons.mts');
    const invoke = (mode: string, approval?: string, exclusiveBucket?: string) => {
      const result = spawnSync(process.execPath, ['--import', 'tsx', script, mode, bundlePath], {
        cwd: process.cwd(), env: { ...environment, ICON_TRANSFER_APPROVAL: approval, ICON_TRANSFER_EXCLUSIVE_BUCKET: exclusiveBucket },
        encoding: 'utf8', windowsHide: true,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    const invokeGarage = (approval: string, exclusiveBucket?: string) => spawnSync(
      process.execPath, ['--import', 'tsx', script, '--import-garage-destination', bundlePath], {
        cwd: process.cwd(), env: { ...environment, ICON_TRANSFER_APPROVAL: approval, ICON_TRANSFER_EXCLUSIVE_BUCKET: exclusiveBucket },
        encoding: 'utf8', windowsHide: true,
      },
    );

    assert.match(invoke('--plan'), /1 icons ready/);
    const plan = invoke('--plan-destination');
    const approval = /ICON_TRANSFER_APPROVAL=([0-9a-f]{64})/.exec(plan)?.[1];
    assert.ok(approval);
    const rejected = spawnSync(process.execPath, ['--import', 'tsx', script, '--import-destination', bundlePath], {
      cwd: process.cwd(), env: { ...environment, ICON_TRANSFER_APPROVAL: 'incorrect' }, encoding: 'utf8', windowsHide: true,
    });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /approval does not match/);
    await objectStore.send(new PutObjectCommand({
      Bucket: S3_BUCKET, Key: objectKey, Body: 'unrelated', ContentType: 'text/plain',
    }));
    const collision = spawnSync(process.execPath, ['--import', 'tsx', script, '--import-destination', bundlePath], {
      cwd: process.cwd(), env: { ...environment, ICON_TRANSFER_APPROVAL: approval }, encoding: 'utf8', windowsHide: true,
    });
    assert.notEqual(collision.status, 0);
    assert.match(collision.stderr, /Object storage ignored If-None-Match/);
    assert.equal((await (await objectStore.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: objectKey }))).Body?.transformToString()), 'unrelated');
    assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).group_icon_url, oldUrl);
    const garageApproval = /ICON_TRANSFER_APPROVAL=([0-9a-f]{64})/.exec(invoke('--plan-garage-destination'))?.[1];
    assert.ok(garageApproval);
    assert.notEqual(garageApproval, approval);
    const withoutConfirmation = invokeGarage(garageApproval);
    assert.notEqual(withoutConfirmation.status, 0);
    assert.match(withoutConfirmation.stderr, /requires ICON_TRANSFER_EXCLUSIVE_BUCKET/);
    const garageCollision = invokeGarage(garageApproval, S3_BUCKET);
    assert.notEqual(garageCollision.status, 0);
    assert.match(garageCollision.stderr, /does not match the bundle or its privacy probe/);
    assert.equal((await (await objectStore.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: objectKey }))).Body?.transformToString()), 'unrelated');
    const lock = new pg.Client({ connectionString: databaseTarget.href });
    await lock.connect();
    try {
      await lock.query("SELECT pg_advisory_lock(hashtextextended('group-planner-icon-transfer', 0))");
      const locked = invokeGarage(garageApproval, S3_BUCKET);
      assert.notEqual(locked.status, 0);
      assert.match(locked.stderr, /Another Garage icon importer holds the database lock/);
    } finally {
      await lock.end();
    }
    await objectStore.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: objectKey }));
    await objectStore.send(new PutObjectCommand({
      Bucket: S3_BUCKET, Key: objectKey, Body: 'group-planner-icon-transfer-privacy-probe-v1',
      ContentType: 'application/octet-stream', Metadata: { 'icon-transfer-probe': version },
    }));
    assert.match(invoke('--import-garage-destination', garageApproval, S3_BUCKET), /1 copied, 0 already imported, 0 failed/);
    const url = await database.groups.findUniqueOrThrow({
      where: { id: groupId }, select: { group_icon_url: true },
    });
    assert.equal(url.group_icon_url, `/api/group/icons?group_id=${groupId}&v=${version}`);
    assert.deepEqual(await getStandaloneGroupIcon(groupId, version), {
      body: png, contentType: 'image/png',
    });
    assert.equal((await fetch(new URL(`/${S3_BUCKET}/${objectKey}`, endpoint))).status, 403);
    assert.match(invoke('--import-garage-destination', garageApproval, S3_BUCKET), /0 copied, 1 already imported, 0 failed/);
    await database.groups.update({ where: { id: groupId }, data: { group_icon_url: oldUrl } });
    assert.match(invoke('--import-garage-destination', garageApproval, S3_BUCKET), /1 copied, 0 already imported, 0 failed/);
    await database.groups.update({ where: { id: groupId }, data: { group_icon_url: oldUrl } });
    await objectStore.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: objectKey }));
    const parallel = () => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveExit, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', script, '--import-garage-destination', bundlePath], {
        cwd: process.cwd(), env: { ...environment, ICON_TRANSFER_APPROVAL: garageApproval, ICON_TRANSFER_EXCLUSIVE_BUCKET: S3_BUCKET },
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += String(chunk); });
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      child.once('error', reject);
      child.once('close', status => resolveExit({ status, stdout, stderr }));
    });
    const results = await Promise.all([parallel(), parallel()]);
    assert.ok(results.some(result => result.status === 0 && /1 copied/.test(result.stdout)));
    assert.ok(results.every(result => result.status === 0 || /Another Garage icon importer holds the database lock/.test(result.stderr)));
    assert.deepEqual(await getStandaloneGroupIcon(groupId, version), { body: png, contentType: 'image/png' });
    assert.match(invoke('--plan'), /0 icons ready, 1 already imported/);
    assert.match(invoke('--import'), /0 copied, 1 already imported, 0 failed/);
    assert.ok(manifest.entries.some(entry => entry.objectKey === objectKey));
  } finally {
    await objectStore.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: objectKey }));
    await database.groups.deleteMany({ where: { id: groupId } });
    await database.public_users.deleteMany({ where: { id: userId } });
    await database.$disconnect();
    objectStore.destroy();
    await rm(bundlePath, { recursive: true, force: true });
    if (previousDatabaseUrl === undefined) delete process.env.APP_DATABASE_URL;
    else process.env.APP_DATABASE_URL = previousDatabaseUrl;
    if (previousBackend === undefined) delete process.env.APP_DATA_BACKEND;
    else process.env.APP_DATA_BACKEND = previousBackend;
  }
});
