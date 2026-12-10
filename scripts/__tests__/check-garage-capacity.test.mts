import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';

test('Garage capacity check fails closed on low, missing or unauthorised metrics', async () => {
  let metrics = 'garage_local_disk_avail{volume="data"} 1024\ngarage_local_disk_avail{volume="metadata"} 512\n';
  const server = createServer((request, response) => {
    if (request.headers.authorization !== 'Bearer synthetic-token') { response.writeHead(401).end(); return; }
    response.writeHead(200).end(metrics);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const env = {
    ...process.env, GARAGE_METRICS_URL: `http://127.0.0.1:${address.port}/metrics`,
    GARAGE_METRICS_TOKEN: 'synthetic-token', GARAGE_MIN_DATA_FREE_BYTES: '1000',
    GARAGE_MIN_META_FREE_BYTES: '500',
  };
  const run = (overrides: Record<string, string> = {}) => new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/check-garage-capacity.mts'], {
      cwd: process.cwd(), env: { ...env, ...overrides }, windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', reject);
    child.once('close', status => resolve({ status, stderr }));
  });
  try {
    assert.equal((await run()).status, 0);
    assert.match((await run({ GARAGE_METRICS_TOKEN: 'wrong-token' })).stderr, /HTTP 401/);
    assert.match((await run({ GARAGE_MIN_DATA_FREE_BYTES: '1025' })).stderr, /data free capacity/);
    assert.match((await run({ GARAGE_MIN_META_FREE_BYTES: '513' })).stderr, /metadata free capacity/);
    metrics = 'garage_local_disk_avail{volume="data"} 1024\n';
    assert.match((await run()).stderr, /Missing Garage metadata capacity metric/);
    metrics += 'garage_local_disk_avail{volume="data"} 1024\n';
    assert.match((await run()).stderr, /duplicate Garage data capacity metric/);
    assert.match((await run({ GARAGE_METRICS_URL: 'http://example.test/metrics' })).stderr, /require a local HTTP or HTTPS/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
