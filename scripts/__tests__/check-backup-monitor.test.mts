import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('backup monitor reports missing, stale and invalid markers to a local alert sink', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'backup-monitor-'));
  const marker = join(directory, 'daily-last-success.json');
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
      BACKUP_ALERT_FORMAT: 'event',
      BACKUP_ALERT_URL: `http://127.0.0.1:${address.port}/backup-alert`,
      SYNTHETIC_SECRET_MUST_NOT_BE_SENT: 'secret-fixture-value',
    };
    const run = () => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts', 'check-backup-monitor.mts')], {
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
    await writeFile(marker, markerData(new Date(Date.now() - 3_600_001).toISOString()));
    const stale = await run();
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /stale_backup/);
    await writeFile(marker, markerData(new Date().toISOString(), new Date(Date.now() + 60_000).toISOString()));
    assert.match((await run()).stderr, /invalid_marker/);
    assert.deepEqual(alerts.map(alert => alert.reason), ['missing_marker', 'stale_backup', 'invalid_marker']);
    assert.ok(alerts.every(alert => alert.event === 'backup_monitor_failure' && !JSON.stringify(alert).includes('secret-fixture-value')));
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('backup monitor fails visibly when its local alert sink rejects the notification', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'backup-monitor-alert-failure-'));
  const server = createServer((_request, response) => response.writeHead(503).end());
  try {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun, reject) => {
      const child = spawn(
        process.execPath, ['--import', 'tsx', resolve('scripts', 'check-backup-monitor.mts')], {
        env: {
          ...process.env, BACKUP_SUCCESS_MARKER: join(directory, 'missing.json'),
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
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('Discord-format fixture alerts use a loopback sink and surface rate limits', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'backup-discord-fixture-'));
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
    const run = (alertUrl: string) => new Promise<{ status: number | null; stderr: string }>((ok, fail) => {
      const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts', 'check-backup-monitor.mts')], {
        env: {
          ...process.env, BACKUP_SUCCESS_MARKER: join(directory, 'missing.json'),
          BACKUP_MONITOR_MAX_AGE_SECONDS: '3600', BACKUP_ALERT_FORMAT: 'discord', BACKUP_ALERT_URL: alertUrl,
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
    status = 429;
    const rejected = await run(url);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /local alert delivery failed/);
    const remote = await run('https://discord.com/api/webhooks/synthetic/token');
    assert.equal(remote.status, 1);
    assert.match(remote.stderr, /local alert delivery failed/);
    assert.equal(bodies.length, 2);
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    await rm(directory, { recursive: true, force: true });
  }
});
