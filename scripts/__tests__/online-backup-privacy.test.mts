import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';

test('online restore refuses a public bucket before uploading icons', {
  skip: process.env.GP_GARAGE_TESTS !== '1',
}, async () => {
  const database = new URL(process.env.APP_DATABASE_URL || '');
  assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
  assert.equal(database.pathname, '/group_planner_rehearsal_validation');
  assert.ok(process.env.GP_ONLINE_BACKUP_DIRECTORY);
  const writes: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    request.resume();
    if (request.method === 'GET' && url.searchParams.get('list-type') === '2') {
      response.writeHead(200, { 'Content-Type': 'application/xml' });
      response.end('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
    } else if (request.method === 'PUT') {
      writes.push(url.pathname);
      response.writeHead(200).end();
    } else if (request.method === 'GET' && url.pathname.includes('rehearsal-privacy-')) {
      response.writeHead(200).end('public');
    } else if (request.method === 'DELETE') {
      response.writeHead(204).end();
    } else {
      response.writeHead(500).end();
    }
  });
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const result = await new Promise<{ code: number | null; stderr: string }>((resolveChild, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx',
        resolve('scripts', 'rehearse-online-garage-fixture.mts'), 'restore'], {
        env: {
          ...process.env, S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
          S3_ACCESS_KEY: 'synthetic', S3_SECRET_KEY: 'synthetic',
        },
        windowsHide: true,
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', code => resolveChild({ code, stderr }));
    });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Anonymous object access was not explicitly denied/);
    assert.equal(writes.length, 1);
    assert.match(writes[0], /^\/group-icons\/rehearsal-privacy-/);
  } finally {
    await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  }
});
