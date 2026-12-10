import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

test('local Garage icon bucket supports private scoped S3 operations', {
  skip: process.env.GP_GARAGE_TESTS !== '1',
}, async () => {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
  assert.ok(S3_ENDPOINT && S3_REGION && S3_ACCESS_KEY && S3_SECRET_KEY);
  const endpoint = new URL(S3_ENDPOINT);
  assert.ok(['http:', 'https:'].includes(endpoint.protocol));
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname));
  assert.equal(endpoint.username, '');
  assert.equal(endpoint.password, '');
  assert.equal(endpoint.pathname, '/');
  assert.equal(endpoint.search, '');
  assert.equal(endpoint.hash, '');
  assert.equal(S3_BUCKET, 'group-icons');

  const client = new S3Client({
    endpoint: endpoint.href,
    region: S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
  });
  const object = { Bucket: S3_BUCKET, Key: `rehearsal/test-${randomUUID()}` };
  const body = Buffer.from('standalone storage validation');
  let uploaded = false;
  try {
    await client.send(new PutObjectCommand({ ...object, Body: body, ContentType: 'text/plain' }));
    uploaded = true;
    const result = await client.send(new GetObjectCommand(object));
    assert.ok(result.Body);
    assert.deepEqual(Buffer.from(await result.Body.transformToByteArray()), body);
    assert.equal(result.ContentType, 'text/plain');
    const anonymous = await fetch(new URL(`/${S3_BUCKET}/${object.Key}`, endpoint));
    assert.equal(anonymous.status, 403);
    await assert.rejects(client.send(new CreateBucketCommand({ Bucket: `unauthorized-${randomUUID()}` })),
      error => typeof error === 'object' && error !== null && '$metadata' in error
        && typeof error.$metadata === 'object' && error.$metadata !== null
        && 'httpStatusCode' in error.$metadata && error.$metadata.httpStatusCode === 403);
    await client.send(new DeleteObjectCommand(object));
    uploaded = false;
    await assert.rejects(client.send(new GetObjectCommand(object)),
      error => typeof error === 'object' && error !== null && '$metadata' in error
        && typeof error.$metadata === 'object' && error.$metadata !== null
        && 'httpStatusCode' in error.$metadata && error.$metadata.httpStatusCode === 404);
  } finally {
    try {
      if (uploaded) await client.send(new DeleteObjectCommand(object));
    } finally {
      client.destroy();
    }
  }
});
