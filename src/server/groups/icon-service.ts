import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError, memberId } from './member-request';
import { validateGroupIcon } from './icon-validation';

function getObjectStore() {
  const { S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY, S3_BUCKET } = process.env;
  if (!S3_ENDPOINT || !S3_ACCESS_KEY || !S3_SECRET_KEY || !S3_BUCKET) {
    throw new Error('Standalone object storage is not configured');
  }
  return {
    client: new S3Client({
      endpoint: S3_ENDPOINT,
      region: process.env.S3_REGION || 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
    }),
    bucket: S3_BUCKET,
  };
}

export async function putStandaloneGroupIcon(userId: string, rawGroupId: unknown, bytes: Buffer, contentType: string) {
  const groupId = memberId(rawGroupId);
  validateGroupIcon(bytes, contentType);

  const permissions = await getGroupPermissionsSnapshot(groupId, [userId]);
  if (!permissions?.permissions.includes('settings_edit')) {
    throw new MemberRequestError(403, 'Forbidden');
  }

  const prisma = getPrisma();
  const group = await prisma.groups.findUnique({ where: { id: groupId }, select: { id: true } });
  if (!group) throw new MemberRequestError(404, 'Group not found');

  const { client, bucket } = getObjectStore();
  const version = crypto.randomUUID();
  const key = `${groupId}/icon/${version}`;
  await client.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: bytes,
    ContentType: contentType,
  }));
  const url = `/api/group/icons?group_id=${encodeURIComponent(groupId)}&v=${version}`;
  // Snapshots may still reference older objects, and a failed update can have committed.
  await prisma.groups.update({ where: { id: groupId }, data: { group_icon_url: url } });
  return { success: true, url };
}

export async function getStandaloneGroupIcon(rawGroupId: unknown, rawVersion: unknown) {
  const groupId = memberId(rawGroupId);
  const version = memberId(rawVersion);
  const group = await getPrisma().groups.findUnique({
    where: { id: groupId },
    select: { group_icon_url: true },
  });
  const expectedUrl = `/api/group/icons?group_id=${encodeURIComponent(groupId)}&v=${version}`;
  if (group?.group_icon_url !== expectedUrl) {
    throw new MemberRequestError(404, 'Group icon not found');
  }

  const { client, bucket } = getObjectStore();
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: `${groupId}/icon/${version}` }));
    if (!object.Body) throw new Error('Stored group icon has no content');
    return {
      body: Buffer.from(await object.Body.transformToByteArray()),
      contentType: object.ContentType || 'application/octet-stream',
    };
  } catch (error) {
    if (typeof error === 'object' && error !== null && '$metadata' in error
      && typeof error.$metadata === 'object' && error.$metadata !== null
      && 'httpStatusCode' in error.$metadata && error.$metadata.httpStatusCode === 404) {
      throw new MemberRequestError(404, 'Group icon not found');
    }
    throw error;
  }
}
