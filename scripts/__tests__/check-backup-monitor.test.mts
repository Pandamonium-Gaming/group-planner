import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { sendAlert } from '../check-backup-monitor.mts';

test('backup monitor reports missing, stale and invalid markers to a local alert sink', async () => {
  const marker = resolve(`.backup-monitor-${randomUUID()}.json`);
  const alerts: Array<Record<string, unknown>> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      alerts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      response.writeHead(204).end();
    });
  });
  try {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const env = {
      ...process.env, BACKUP_SUCCESS_MARKER: marker, BACKUP_MONITOR_MAX_AGE_SECONDS: '3600',
      BACKUP_ALERT_FORMAT: 'event', BACKUP_ALERT_ALLOW_DISCORD: '',
      BACKUP_ALERT_URL: `http://127.0.0.1:${address.port}/backup-alert`,
      SYNTHETIC_SECRET_MUST_NOT_BE_SENT: 'secret-fixture-value',
    };
    const run = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts', 'check-backup-monitor.mts'), ...args], {
        env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', status => resolveRun({ status, stdout, stderr }));
    });
    const markerData = (capturedAt: string, verifiedAt = new Date().toISOString()) => JSON.stringify({
      format: 1, snapshotId: 'a'.repeat(64), snapshotPath: '/C/fixture/snapshot',
      capturedAt, verifiedAt,
    });
    const fresh = await run();
    assert.equal(fresh.status, 1);
    assert.match(fresh.stderr, /missing_marker/);
    await writeFile(marker, markerData(new Date().toISOString()));
    assert.equal((await run()).status, 0);
    const failedRun = await run('--run-failure');
    assert.equal(failedRun.status, 1);
    assert.match(failedRun.stderr, /backup_run_failed/);
    assert.doesNotMatch(failedRun.stdout + failedRun.stderr, /secret-fixture-value/);
    await writeFile(marker, markerData(new Date(Date.now() - 3_600_001).toISOString()));
    const stale = await run();
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /stale_backup/);
    await writeFile(marker, markerData(new Date().toISOString(), new Date(Date.now() + 60_000).toISOString()));
    assert.match((await run()).stderr, /invalid_marker/);
    assert.deepEqual(alerts.map(alert => alert.reason), ['missing_marker', 'backup_run_failed', 'stale_backup', 'invalid_marker']);
    assert.ok(alerts.every(alert => alert.event === 'backup_monitor_failure' && !JSON.stringify(alert).includes('secret-fixture-value')));
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    await rm(marker, { force: true });
  }
});

test('backup monitor fails visibly when its local alert sink rejects the notification', async () => {
  const marker = resolve(`.backup-monitor-${randomUUID()}.json`);
  const server = createServer((_request, response) => response.writeHead(503).end());
  try {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun, reject) => {
      const child = spawn(
        process.execPath, ['--import', 'tsx', resolve('scripts', 'check-backup-monitor.mts')], {
        env: {
          ...process.env, BACKUP_SUCCESS_MARKER: marker, BACKUP_ALERT_ALLOW_DISCORD: '',
          BACKUP_MONITOR_MAX_AGE_SECONDS: '3600', BACKUP_ALERT_FORMAT: 'event',
          BACKUP_ALERT_URL: `http://127.0.0.1:${address.port}/backup-alert`,
        },
          windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', status => resolveRun({ status, stdout, stderr }));
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /local alert delivery failed/);
    assert.match(result.stderr, /alert_delivery_http_503/);
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
  }
});

test('run failure reports a missing alert destination', async () => {
  const result = await new Promise<{ status: number | null; stderr: string }>((ok, fail) => {
    const child = spawn(process.execPath, [
      '--import', 'tsx', resolve('scripts', 'check-backup-monitor.mts'), '--run-failure',
    ], {
      env: { ...process.env, BACKUP_ALERT_URL: '', BACKUP_ALERT_ALLOW_DISCORD: '' },
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', fail);
    child.on('close', status => ok({ status, stderr }));
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /backup_run_failed.*alert delivery failed.*alert_endpoint_not_configured/);
});

test('Discord-format fixture alerts use a loopback sink and surface rate limits', async () => {
  const marker = resolve(`.backup-monitor-${randomUUID()}.json`);
  const bodies: unknown[] = [];
  let status = 204;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.writeHead(status).end();
    });
  });
  try {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const run = (alertUrl: string, ...args: string[]) => new Promise<{ status: number | null; stderr: string }>((ok, fail) => {
      const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts', 'check-backup-monitor.mts'), ...args], {
        env: {
          ...process.env, BACKUP_SUCCESS_MARKER: marker, BACKUP_ALERT_ALLOW_DISCORD: '',
          BACKUP_MONITOR_MAX_AGE_SECONDS: '3600', BACKUP_ALERT_FORMAT: 'discord', BACKUP_ALERT_URL: alertUrl,
          SYNTHETIC_SECRET_MUST_NOT_BE_SENT: 'secret-fixture-value',
        },
        windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('error', fail);
      child.on('close', result => ok({ status: result, stderr }));
    });
    const url = `http://127.0.0.1:${address.port}/backup-alert`;
    const delivered = await run(url);
    assert.equal(delivered.status, 1);
    assert.match(delivered.stderr, /missing_marker/);
    assert.doesNotMatch(delivered.stderr, /delivery failed/);
    assert.deepEqual(bodies, [{ content: 'Backup monitor failed: missing_marker.' }]);
    const failedRun = await run(url, '--run-failure');
    assert.equal(failedRun.status, 1);
    assert.match(failedRun.stderr, /backup_run_failed/);
    assert.deepEqual(bodies[1], { content: 'Backup monitor failed: backup_run_failed.' });
    status = 429;
    const rejected = await run(url, '--run-failure');
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /local alert delivery failed/);
    assert.match(rejected.stderr, /backup_run_failed.*alert_delivery_http_429/);
    assert.doesNotMatch(rejected.stderr + JSON.stringify(bodies), /secret-fixture-value/);
    const remote = await run('https://discord.com/api/webhooks/synthetic/token');
    assert.equal(remote.status, 1);
    assert.match(remote.stderr, /local alert delivery failed/);
    assert.equal(bodies.length, 3);
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
  }
});

test('Discord delivery requires explicit opt-in and uses a credential-safe transport', async () => {
  const url = 'https://discord.com/api/webhooks/123456789012345678/synthetic_token-123';
  const env = { BACKUP_ALERT_URL: url, BACKUP_ALERT_FORMAT: 'discord', BACKUP_ALERT_ALLOW_DISCORD: '1' };
  let calls = 0;
  const transport: typeof fetch = async (input, init) => {
    calls++;
    assert.equal(String(input), url);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.deepEqual(init?.headers, { 'Content-Type': 'application/json' });
    assert.ok(init?.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(String(init?.body)), { content: 'Backup monitor failed: missing_marker.' });
    return new Response(null, { status: 204 });
  };
  await sendAlert('missing_marker', env, transport);
  assert.equal(calls, 1);

  for (const invalid of [
    { ...env, BACKUP_ALERT_ALLOW_DISCORD: '' },
    { ...env, BACKUP_ALERT_FORMAT: 'event' },
    { ...env, BACKUP_ALERT_FORMAT: undefined },
    ...[
      'http://discord.com/api/webhooks/123/token',
      'https://discord.com.evil.example/api/webhooks/123/token',
      'https://discord.com@evil.example/api/webhooks/123/token',
      'https://user@discord.com/api/webhooks/123/token',
      'https://discord.com:443/api/webhooks/123/token',
      'https://discord.com/api/webhooks/abc/token',
      'https://discord.com/api/webhooks/123/token?wait=true',
      'https://discord.com/api/webhooks/123/token#fragment',
      'https://discord.com/api/webhooks/123/token/extra',
      'https://discord.com/api/webhooks/123/%74oken',
      'http://127.0.0.1/other',
      'not a url',
    ].map(BACKUP_ALERT_URL => ({ ...env, BACKUP_ALERT_URL })),
  ]) {
    await assert.rejects(sendAlert('missing_marker', invalid, transport));
  }
  assert.equal(calls, 1);
});

test('Discord delivery surfaces HTTP, redirect, timeout and transport failures without credentials', async () => {
  const url = 'https://discord.com/api/webhooks/123456789012345678/synthetic_secret-token';
  const env = { BACKUP_ALERT_URL: url, BACKUP_ALERT_FORMAT: 'discord', BACKUP_ALERT_ALLOW_DISCORD: '1' };
  const cases: Array<[typeof fetch, string]> = [
    [async () => new Response(null, { status: 429 }), 'alert_delivery_http_429'],
    [async () => new Response(null, { status: 302 }), 'alert_delivery_http_302'],
    [async () => { throw new DOMException('secret ' + url, 'TimeoutError'); }, 'alert_delivery_timeout'],
    [async () => { throw new Error('secret ' + url); }, 'alert_delivery_request_failed'],
  ];
  for (const [transport, expected] of cases) {
    await assert.rejects(sendAlert('stale_backup', env, transport), error => {
      assert.equal((error as Error).message, expected);
      assert.doesNotMatch(String(error), /synthetic_secret-token/);
      return true;
    });
  }
});

test('loopback alerts refuse redirects instead of following them', async () => {
  let followed = false;
  const server = createServer((request, response) => {
    if (request.url === '/backup-alert') {
      response.writeHead(302, { Location: '/redirect-target' }).end();
    } else {
      followed = true;
      response.writeHead(204).end();
    }
  });
  try {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await assert.rejects(sendAlert('missing_marker', {
      BACKUP_ALERT_URL: `http://127.0.0.1:${address.port}/backup-alert`,
    }), /alert_delivery_request_failed/);
    assert.equal(followed, false);
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
  }
});

test('the configured timeout aborts a stalled delivery', async () => {
  const transport: typeof fetch = async (_input, init) => new Promise((_ok, fail) => {
    const signal = init?.signal;
    assert.ok(signal);
    signal.addEventListener('abort', () => fail(signal.reason), { once: true });
  });
  await assert.rejects(sendAlert('missing_marker', {
    BACKUP_ALERT_URL: 'https://discord.com/api/webhooks/123456789012345678/synthetic-token',
    BACKUP_ALERT_FORMAT: 'discord',
    BACKUP_ALERT_ALLOW_DISCORD: '1',
  }, transport), /alert_delivery_timeout/);
});
