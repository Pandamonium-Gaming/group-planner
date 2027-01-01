import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { validateGroupIcon } from '../src/server/groups/icon-validation.ts';
import { readBackupManifest, verifyBackupFiles } from './backup-manifest.mts';
import { assertIconObjectPrivate, type IconTransferDestination } from './icon-transfer-destination.mts';
import { snapshotIconReferences, type IconReference } from './online-backup-export.mts';
import { readIconArchive } from './read-icon-archive.mts';

type ArchivedIcon = IconReference & { contentType: string; bytes: string; sha256: string };
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export async function restoreBackupIcons(options: {
  directory: string;
  destination: IconTransferDestination;
  storage: S3Client;
}) {
  const { directory, destination, storage } = options;
  const { manifest } = await readBackupManifest(directory);
  if (manifest.format !== 2) throw new Error('Icon recovery requires a logical backup');
  await verifyBackupFiles(directory, manifest);
  const client = new Client({ connectionString: destination.databaseUrl });
  await client.connect();
  let expected: IconReference[];
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expected = await snapshotIconReferences(client);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
  async function visitIcons(visit?: (entry: IconReference & { contentType: string; body: Buffer }) => Promise<void>) {
    let index = 0;
    for await (const value of readIconArchive(join(directory, 'icons.json'))) {
      if (typeof value !== 'object' || value === null) throw new Error('Invalid online icon archive entry');
      const entry = value as Partial<ArchivedIcon>;
      const wanted = expected[index++];
      if (!wanted || entry.groupId !== wanted.groupId || entry.version !== wanted.version || entry.key !== wanted.key
        || typeof entry.bytes !== 'string' || typeof entry.contentType !== 'string'
        || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        throw new Error('Invalid online icon archive entry');
      }
      const bytes = Buffer.from(entry.bytes, 'base64');
      if (bytes.toString('base64') !== entry.bytes || sha256(bytes) !== entry.sha256) {
        throw new Error('Online icon archive content differs from its manifest');
      }
      validateGroupIcon(bytes, entry.contentType);
      if (visit) await visit({ ...wanted, contentType: entry.contentType, body: bytes });
    }
    if (index !== expected.length) throw new Error('Icon archive inventory differs from restored database');
  }
  await visitIcons();
  const inventory = await storage.send(new ListObjectsV2Command({ Bucket: destination.bucket, MaxKeys: 1 }));
  if (inventory.Contents?.length || inventory.IsTruncated) throw new Error('Restore bucket must be empty');
  const probe = `rehearsal-privacy-${randomUUID()}`;
  try {
    await storage.send(new PutObjectCommand({ Bucket: destination.bucket, Key: probe, Body: 'synthetic privacy probe' }));
    await assertIconObjectPrivate(destination, probe);
  } finally {
    await storage.send(new DeleteObjectCommand({ Bucket: destination.bucket, Key: probe }));
  }
  await visitIcons(async entry => {
    await storage.send(new PutObjectCommand({
      Bucket: destination.bucket, Key: entry.key, Body: entry.body, ContentType: entry.contentType,
    }));
    const restored = await storage.send(new GetObjectCommand({ Bucket: destination.bucket, Key: entry.key }));
    if (!restored.Body || restored.ContentType !== entry.contentType) throw new Error('Restored icon metadata differs');
    const reader = restored.Body.transformToWebStream().getReader();
    let offset = 0;
    let done = false;
    try {
      while (!done) {
        const part = await reader.read();
        done = part.done;
        if (part.value) {
          const end = offset + part.value.byteLength;
          if (end > entry.body.length || !Buffer.from(part.value).equals(entry.body.subarray(offset, end))) {
            throw new Error('Restored icon bytes differ');
          }
          offset = end;
        }
      }
      if (offset !== entry.body.length) throw new Error('Restored icon bytes differ');
    } finally {
      try {
        if (!done) await reader.cancel();
      } finally {
        reader.releaseLock();
      }
    }
    await assertIconObjectPrivate(destination, entry.key);
  });
  return expected.length;
}
