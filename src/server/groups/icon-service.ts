import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError, memberId } from './member-request';

const MAX_ICON_BYTES = 5 * 1024 * 1024;
const ICON_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function hasExpectedSignature(bytes: Buffer, contentType: string) {
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (contentType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6));
  if (contentType === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

export async function putStandaloneGroupIcon(userId: string, rawGroupId: unknown, bytes: Buffer, contentType: string) {
  const groupId = memberId(rawGroupId);
  if (bytes.length === 0 || bytes.length > MAX_ICON_BYTES) {
    throw new MemberRequestError(413, 'Group icons must be no larger than 5 MB');
  }
  if (!ICON_CONTENT_TYPES.has(contentType) || !hasExpectedSignature(bytes, contentType)) {
    throw new MemberRequestError(400, 'Upload a valid JPEG, PNG, GIF or WebP image');
  }

  const permissions = await getGroupPermissionsSnapshot(groupId, [userId]);
  if (!permissions?.permissions.includes('settings_edit')) {
    throw new MemberRequestError(403, 'Forbidden');
  }

  const prisma = getPrisma();
  const group = await prisma.groups.findUnique({ where: { id: groupId }, select: { group_icon_url: true } });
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
  try {
    await prisma.groups.update({ where: { id: groupId }, data: { group_icon_url: url } });
  } catch (error) {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    } catch (cleanupError) {
      console.error('[group-icon] Failed to remove an unreferenced upload:', cleanupError);
    }
    throw error;
  }

  const previousPrefix = `/api/group/icons?group_id=${encodeURIComponent(groupId)}&v=`;
  const previousVersion = group.group_icon_url?.startsWith(previousPrefix)
    ? group.group_icon_url.slice(previousPrefix.length)
    : null;
  if (previousVersion && UUID_PATTERN.test(previousVersion)) {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: `${groupId}/icon/${previousVersion}` }));
    } catch (error) {
      console.warn('[group-icon] Failed to remove the previous icon object:', error);
    }
  }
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
