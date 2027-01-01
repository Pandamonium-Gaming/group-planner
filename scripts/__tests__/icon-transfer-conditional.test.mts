import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { beginIconTransferBundle } from '../icon-transfer-bundle.mts';

test('destination importer rejects collisions and resumes with conditional S3 writes', {
  skip: !process.env.GP_STANDALONE_TEST_DATABASE_URL,
}, async () => {
  const databaseUrl = process.env.GP_STANDALONE_TEST_DATABASE_URL!;
  const databaseTarget = new URL(databaseUrl);
  assert.ok(['localhost', '127.0.0.1'].includes(databaseTarget.hostname));
  assert.equal(databaseTarget.pathname, '/group_planner_rehearsal_validation');
  assert.equal(databaseTarget.search, '');
  const objects = new Map<string, { bytes: Buffer; type: string; etag: string; metadata: Record<string, string> }>();
  let publicReads = false;
  const server = createServer(async (request, response) => {
    const key = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    if (!request.headers.authorization) {
      const object = objects.get(key);
      if (publicReads && object) response.writeHead(200).end(object.bytes);
      else response.writeHead(403).end();
      return;
    }
    if (request.method === 'DELETE') { objects.delete(key); response.writeHead(204).end(); return; }
    const existing = objects.get(key);
    if (request.method === 'PUT') {
      if ((request.headers['if-none-match'] === '*' && existing)
        || (request.headers['if-match'] && request.headers['if-match'] !== existing?.etag)) {
        response.writeHead(412, { 'Content-Type': 'application/xml' }).end('<Error><Code>PreconditionFailed</Code></Error>');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      const etag = `"${createHash('md5').update(bytes).digest('hex')}"`;
      const metadata = Object.fromEntries(Object.entries(request.headers)
        .filter(([name, value]) => name.startsWith('x-amz-meta-') && typeof value === 'string')
        .map(([name, value]) => [name.slice('x-amz-meta-'.length), value as string]));
      objects.set(key, { bytes, type: String(request.headers['content-type']), etag, metadata });
      response.writeHead(200, { ETag: etag }).end();
      return;
    }
    if (request.method === 'GET' && existing) {
      response.writeHead(200, { ETag: existing.etag, 'Content-Type': existing.type,
        ...Object.fromEntries(Object.entries(existing.metadata).map(([name, value]) => [`x-amz-meta-${name}`, value])) });
      response.end(existing.bytes);
      return;
    }
    response.writeHead(404, { 'Content-Type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>');
  });
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local S3 test server failed to start');
  const endpoint = `http://127.0.0.1:${address.port}`;
  process.env.APP_DATABASE_URL = databaseUrl;
  process.env.APP_DATA_BACKEND = 'postgres';
  const database = getPrisma();
  const groupId = randomUUID();
  const userId = randomUUID();
  const version = randomUUID();
  const objectPath = `/icons/${groupId}/icon/${version}`;
  const oldUrl = 'https://uphtjyfuuhhekvwtzgon.supabase.co/storage/v1/object/public/aoc-guild-icons/test/old.png';
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const bundlePath = resolve('.backups', `conditional-icon-test-${randomUUID()}`);
  const environment = {
    ...process.env, ICON_TRANSFER_DATABASE_URL: databaseUrl, APP_DATABASE_URL: databaseUrl,
    APP_DATA_BACKEND: 'postgres', S3_ENDPOINT: endpoint, S3_BUCKET: 'icons',
    S3_REGION: 'test-region', S3_ACCESS_KEY: 'test-key', S3_SECRET_KEY: 'test-secret',
  };
  async function invoke(mode: string, approval?: string, exclusiveBucket?: string) {
    const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts', 'transfer-group-icons.mts'), mode, bundlePath], {
      cwd: process.cwd(), env: { ...environment, ICON_TRANSFER_APPROVAL: approval, ICON_TRANSFER_EXCLUSIVE_BUCKET: exclusiveBucket }, windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const status = await new Promise<number | null>((resolveExit, reject) => {
      child.once('error', reject);
      child.once('close', resolveExit);
    });
    return { status, stdout, stderr };
  }
  try {
    await database.public_users.create({ data: {
      id: userId, discord_id: BigInt(`0x${randomBytes(8).toString('hex')}`).toString(), display_name: 'Local S3 fixture',
    } });
    await database.groups.create({ data: {
      id: groupId, name: 'Local S3 fixture', slug: `conditional-${groupId}`, created_by: userId, group_icon_url: oldUrl,
    } });
    const writer = await beginIconTransferBundle(bundlePath, resolve('.backups'));
    await writer.addObject({ groupId, oldUrl, sourceObjectPath: 'test/old.png', version, contentType: 'image/png', bytes: png });
    await writer.finish({ sourceProject: 'development',
      sourceUrl: 'https://uphtjyfuuhhekvwtzgon.supabase.co', sourceBucket: 'aoc-guild-icons', unchanged: [] });
    const plan = await invoke('--plan-destination');
    assert.equal(plan.status, 0, plan.stderr);
    const approval = /ICON_TRANSFER_APPROVAL=([0-9a-f]{64})/.exec(plan.stdout)?.[1];
    assert.ok(approval);
    const unrelated = Buffer.from('unrelated');
    objects.set(objectPath, { bytes: unrelated, type: 'text/plain', etag: '"other"', metadata: {} });
    const collision = await invoke('--import-destination', approval);
    assert.notEqual(collision.status, 0);
    assert.match(collision.stderr, /does not match the bundle or its privacy probe/);
    assert.deepEqual(objects.get(objectPath)?.bytes, unrelated);
    assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).group_icon_url, oldUrl);
    objects.delete(objectPath);
    publicReads = true;
    const publicBucket = await invoke('--import-destination', approval);
    assert.notEqual(publicBucket.status, 0);
    assert.match(publicBucket.stderr, /Anonymous object access was not explicitly denied/);
    assert.equal(objects.get(objectPath)?.bytes.toString(), 'group-planner-icon-transfer-privacy-probe-v1');
    assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).group_icon_url, oldUrl);
    publicReads = false;
    objects.delete(objectPath);
    const first = await invoke('--import-destination', approval);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /1 copied/);
    assert.deepEqual(objects.get(objectPath)?.bytes, png);
    await database.groups.update({ where: { id: groupId }, data: { group_icon_url: oldUrl } });
    const probe = Buffer.from('group-planner-icon-transfer-privacy-probe-v1');
    objects.set(objectPath, { bytes: probe, type: 'application/octet-stream',
      etag: '"probe"', metadata: { 'icon-transfer-probe': version } });
    const resumed = await invoke('--import-destination', approval);
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(resumed.stdout, /1 copied/);
    const retry = await invoke('--import-destination', approval);
    assert.equal(retry.status, 0, retry.stderr);
    assert.match(retry.stdout, /1 already imported/);

    await database.groups.update({ where: { id: groupId }, data: { group_icon_url: oldUrl } });
    objects.delete(objectPath);
    const garagePlan = await invoke('--plan-garage-destination');
    assert.equal(garagePlan.status, 0, garagePlan.stderr);
    const garageApproval = /ICON_TRANSFER_APPROVAL=([0-9a-f]{64})/.exec(garagePlan.stdout)?.[1];
    assert.ok(garageApproval);
    publicReads = true;
    const garagePublic = await invoke('--import-garage-destination', garageApproval, 'icons');
    assert.notEqual(garagePublic.status, 0);
    assert.match(garagePublic.stderr, /Anonymous object access was not explicitly denied/);
    assert.equal(objects.get(objectPath)?.bytes.toString(), 'group-planner-icon-transfer-privacy-probe-v1');
    assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).group_icon_url, oldUrl);
    publicReads = false;
    const garageRetry = await invoke('--import-garage-destination', garageApproval, 'icons');
    assert.equal(garageRetry.status, 0, garageRetry.stderr);
    assert.deepEqual(objects.get(objectPath)?.bytes, png);
  } finally {
    await database.groups.deleteMany({ where: { id: groupId } });
    await database.public_users.deleteMany({ where: { id: userId } });
    await database.$disconnect();
    await rm(bundlePath, { recursive: true, force: true });
    await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  }
});
