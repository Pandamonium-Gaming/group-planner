import { MemberRequestError } from './member-request';

export const MAX_GROUP_ICON_BYTES = 5 * 1024 * 1024;
const ICON_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function hasExpectedSignature(bytes: Buffer, contentType: string) {
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (contentType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6));
  if (contentType === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

export function validateGroupIcon(bytes: Buffer, contentType: string) {
  if (bytes.length === 0 || bytes.length > MAX_GROUP_ICON_BYTES) {
    throw new MemberRequestError(413, 'Group icons must be no larger than 5 MB');
  }
  if (!ICON_CONTENT_TYPES.has(contentType) || !hasExpectedSignature(bytes, contentType)) {
    throw new MemberRequestError(400, 'Upload a valid JPEG, PNG, GIF or WebP image');
  }
}
