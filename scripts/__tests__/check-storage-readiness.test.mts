import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

function run(env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, ['scripts/check-storage-readiness.mts'], {
    cwd: process.cwd(), env, encoding: 'utf8', windowsHide: true,
  });
  assert.ifError(result.error);
  return result;
}

test('readiness rejects insecure endpoints and invalid certificate thresholds', () => {
  const env = {
    ...process.env, S3_ENDPOINT: 'http://localhost:1234', S3_REGION: 'test',
    S3_BUCKET: 'group-icons', S3_ACCESS_KEY: 'test', S3_SECRET_KEY: 'test',
    S3_HEALTHCHECK_KEY: 'health/object', STORAGE_CERT_MIN_DAYS: '30',
  };
  assert.match(run(env).stderr, /requires an HTTPS origin/);
  assert.match(run({ ...env, S3_ENDPOINT: 'https://localhost:1234', STORAGE_CERT_MIN_DAYS: '-1' }).stderr,
    /must be an integer between 0 and 3650/);
  assert.match(run({ ...env, S3_ENDPOINT: 'https://localhost:1234', S3_HEALTHCHECK_KEY: '../object' }).stderr,
    /Invalid readiness bucket or object key/);
});

test('readiness detects TLS, access, privacy and expiry failures against a local HTTPS fixture', {
  skip: process.env.GP_STORAGE_READINESS_TESTS !== '1',
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'storage-readiness-'));
  const cert = join(directory, 'cert.pem');
  const key = join(directory, 'key.pem');
  let publicGet = false;
  const invoke = (env: NodeJS.ProcessEnv) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/check-storage-readiness.mts'], { env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
  });
  try {
    execFileSync(process.env.OPENSSL_BIN || 'openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout', key, '-out', cert,
    ], { stdio: 'ignore', windowsHide: true });
    const server = createServer({ cert: await readFile(cert), key: await readFile(key) }, (request, response) => {
      const signed = request.headers.authorization?.includes('Credential=good/');
      const objectExists = new URL(request.url || '/', 'https://localhost').pathname === '/group-icons/health/object';
      response.statusCode = signed ? (objectExists ? 200 : 404) : (publicGet && request.method === 'GET' ? 200 : 403);
      response.end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const env = {
        ...process.env, NODE_EXTRA_CA_CERTS: cert, S3_ENDPOINT: `https://127.0.0.1:${address.port}`,
        S3_REGION: 'test', S3_BUCKET: 'group-icons', S3_ACCESS_KEY: 'good', S3_SECRET_KEY: 'fixture-secret',
        S3_HEALTHCHECK_KEY: 'health/object', STORAGE_CERT_MIN_DAYS: '1',
      };
      const healthy = await invoke(env);
      assert.equal(healthy.code, 0, healthy.stderr);
      assert.match(healthy.stdout, /Storage readiness passed/);
      const denied = await invoke({ ...env, S3_ACCESS_KEY: 'bad' });
      assert.notEqual(denied.code, 0);
      assert.match(denied.stderr, /Authenticated storage object check failed \(HTTP 403\)/);
      const missing = await invoke({ ...env, S3_HEALTHCHECK_KEY: 'health/missing' });
      assert.notEqual(missing.code, 0);
      assert.match(missing.stderr, /Authenticated storage object check failed \(HTTP 404\)/);
      const expiring = await invoke({ ...env, STORAGE_CERT_MIN_DAYS: '3' });
      assert.notEqual(expiring.code, 0);
      assert.match(expiring.stderr, /expires within 3 days/);
      const untrusted = await invoke({ ...env, NODE_EXTRA_CA_CERTS: '' });
      assert.notEqual(untrusted.code, 0);
      publicGet = true;
      const exposed = await invoke(env);
      assert.notEqual(exposed.code, 0);
      assert.match(exposed.stderr, /Anonymous storage GET check returned HTTP 200/);
      assert.doesNotMatch(denied.stderr, /fixture-secret/);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('readiness checks real private object access, credentials and certificate expiry', {
  skip: process.env.GP_STORAGE_READINESS_S3_TESTS !== '1',
}, async () => {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
  assert.ok(S3_ENDPOINT && S3_REGION && S3_ACCESS_KEY && S3_SECRET_KEY);
  const endpoint = new URL(S3_ENDPOINT);
  assert.equal(endpoint.protocol, 'https:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname));
  assert.equal(endpoint.pathname, '/');
  assert.equal(endpoint.search, '');
  assert.equal(endpoint.hash, '');
  assert.equal(endpoint.username, '');
  assert.equal(endpoint.password, '');
  assert.equal(S3_BUCKET, 'group-icons');
  const key = `readiness-test/${randomUUID()}`;
  const client = new S3Client({
    endpoint: endpoint.href, region: S3_REGION, forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
  });
  try {
    await client.send(new PutObjectCommand({ Bucket: S3_BUCKET, Key: key, Body: 'readiness fixture' }));
    const env = { ...process.env, S3_HEALTHCHECK_KEY: key, STORAGE_CERT_MIN_DAYS: '30' };
    const healthy = run(env);
    assert.equal(healthy.status, 0, healthy.stderr);
    assert.match(healthy.stdout, /Storage readiness passed/);
    const badCredentials = run({ ...env, S3_SECRET_KEY: 'wrong-secret' });
    assert.notEqual(badCredentials.status, 0);
    assert.match(badCredentials.stderr, /Authenticated storage object check failed/);
    const missing = run({ ...env, S3_HEALTHCHECK_KEY: `${key}-missing` });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Authenticated storage object check failed/);
    const expiring = run({ ...env, STORAGE_CERT_MIN_DAYS: '366' });
    assert.notEqual(expiring.status, 0);
    assert.match(expiring.stderr, /expires within 366 days/);
    assert.doesNotMatch(badCredentials.stderr, /wrong-secret/);
  } finally {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: key }));
    } finally {
      client.destroy();
    }
  }
});
