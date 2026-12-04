import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { decryptFixtureBackup, encryptFixtureBackup, writeDecryptedFixtureBackup } from './encrypted-backup-fixture.mts';

const endpointValue = process.env.S3_ENDPOINT;
const source = process.env.GP_ONLINE_BACKUP_DIRECTORY;
const target = process.env.GP_DECRYPTED_BACKUP_DIRECTORY;
const accessKeyId = process.env.S3_ACCESS_KEY;
const secretAccessKey = process.env.S3_SECRET_KEY;
if (!endpointValue || !source || !target || !accessKeyId || !secretAccessKey) {
  throw new Error('Disposable encrypted backup fixture settings are required');
}
const endpoint = new URL(endpointValue);
if (endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
  || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
  || process.env.S3_REGION !== 'garage') {
  throw new Error('Encrypted backup rehearsal requires a loopback Garage endpoint');
}
const bucket = 'backup-fixtures';
const key = randomBytes(32);
const objectKey = `rehearsal/${randomUUID()}.enc`;
const client = new S3Client({
  endpoint: endpoint.href, region: 'garage', forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
});
try {
  const encrypted = await encryptFixtureBackup(source, key);
  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptFixtureBackup(tampered, key));
  assert.throws(() => decryptFixtureBackup(encrypted, randomBytes(32)));
  await client.send(new PutObjectCommand({
    Bucket: bucket, Key: objectKey, Body: encrypted, ContentType: 'application/octet-stream',
  }));
  const anonymousUrl = new URL(`/${bucket}/${objectKey}`, endpoint);
  assert.equal((await fetch(anonymousUrl, { redirect: 'error' })).status, 403);
  const stored = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }));
  if (!stored.Body) throw new Error('Encrypted fixture backup has no body');
  const downloaded = Buffer.from(await stored.Body.transformToByteArray());
  assert.deepEqual(downloaded, encrypted);
  const files = decryptFixtureBackup(downloaded, key);
  await writeDecryptedFixtureBackup(target, files);
  console.log('Encrypted fixture uploaded, privately downloaded, authenticated and restored; altered data and a wrong key were rejected.');
} finally {
  key.fill(0);
  client.destroy();
}
