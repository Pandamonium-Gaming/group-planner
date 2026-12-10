import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from '../../src/server/groups/icon-service.ts';

test('standalone icon service stores and serves icons with local Garage', {
  skip: process.env.GP_GARAGE_TESTS !== '1',
}, async () => {
  const { GP_STANDALONE_TEST_DATABASE_URL, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
  assert.ok(GP_STANDALONE_TEST_DATABASE_URL && S3_ENDPOINT && S3_REGION && S3_ACCESS_KEY && S3_SECRET_KEY);
  const database = new URL(GP_STANDALONE_TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
  assert.equal(database.pathname, '/group_planner_rehearsal_validation');
  assert.equal(database.search, '');
  assert.equal(database.hash, '');
  const endpoint = new URL(S3_ENDPOINT);
  assert.ok(['http:', 'https:'].includes(endpoint.protocol));
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname));
  assert.equal(endpoint.username, '');
  assert.equal(endpoint.password, '');
  assert.equal(endpoint.pathname, '/');
  assert.equal(endpoint.search, '');
  assert.equal(endpoint.hash, '');
  assert.equal(S3_BUCKET, 'group-icons');
  process.env.APP_DATABASE_URL = database.href;
  process.env.APP_DATA_BACKEND = 'postgres';

  const prisma = getPrisma();
  const client = new S3Client({
    endpoint: endpoint.href, region: S3_REGION, forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
  });
  const userId = randomUUID();
  const groupId = randomUUID();
  const discordId = BigInt(`0x${randomBytes(8).toString('hex')}`).toString();
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  let objectKey: string | undefined;
  try {
    await prisma.public_users.create({ data: { id: userId, discord_id: discordId } });
    await prisma.groups.create({ data: { id: groupId, name: 'Storage validation', slug: `storage-${groupId}`, created_by: userId } });
    await prisma.group_members.create({ data: { group_id: groupId, user_id: userId, role: 'admin' } });
    const saved = await putStandaloneGroupIcon(userId, groupId, png, 'image/png');
    const url = new URL(saved.url, 'http://localhost');
    const version = url.searchParams.get('v');
    assert.ok(version);
    objectKey = `${groupId}/icon/${version}`;
    assert.deepEqual(await getStandaloneGroupIcon(groupId, version), { body: png, contentType: 'image/png' });
  } finally {
    try {
      try {
        if (objectKey) await client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: objectKey }));
      } finally {
        await prisma.groups.deleteMany({ where: { id: groupId } });
        await prisma.public_users.deleteMany({ where: { id: userId } });
        await prisma.admin_discord_notifications.deleteMany({
          where: { OR: [{ group_id: groupId }, { subject_id: userId }] },
        });
      }
    } finally {
      client.destroy();
      await prisma.$disconnect();
    }
  }
});
