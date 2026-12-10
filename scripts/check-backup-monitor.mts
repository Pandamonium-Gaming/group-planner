import { lstat, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';

type Marker = {
  format: 1;
  snapshotId: string;
  snapshotPath: string;
  capturedAt: string;
  verifiedAt: string;
};

function positiveSeconds(name: string) {
  const value = process.env[name];
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error('invalid_configuration');
  return BigInt(value);
}

async function sendAlert(reason: string) {
  const value = process.env.BACKUP_ALERT_URL;
  if (!value) return;
  const url = new URL(value);
  const address = url.hostname.replace(/^\[|\]$/g, '');
  const loopback = address === 'localhost' || (isIP(address) === 4 && address.startsWith('127.'))
    || address === '::1';
  if (!loopback || url.protocol !== 'http:' || url.username || url.password
    || url.pathname !== '/backup-alert' || url.search || url.hash) {
    throw new Error('alert_endpoint_must_be_loopback');
  }
  const format = process.env.BACKUP_ALERT_FORMAT ?? 'event';
  if (format !== 'event' && format !== 'discord') throw new Error('invalid_alert_format');
  const body = format === 'discord'
    ? { content: `Backup monitor failed: ${reason}.` }
    : { event: 'backup_monitor_failure', reason, observedAt: new Date().toISOString() };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  await response.body?.cancel();
  if (response.status < 200 || response.status >= 300) throw new Error(`alert_delivery_http_${response.status}`);
}

async function main() {
  let reason: string | undefined;
  try {
    const markerPath = process.env.BACKUP_SUCCESS_MARKER;
    if (!markerPath) throw new Error('invalid_configuration');
    const maxAge = positiveSeconds('BACKUP_MONITOR_MAX_AGE_SECONDS');
    const info = await lstat(markerPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 16 * 1024) {
      throw new Error('invalid_marker');
    }
    const marker = JSON.parse(await readFile(markerPath, 'utf8')) as Partial<Marker>;
    if (marker.format !== 1 || typeof marker.snapshotId !== 'string'
      || !/^[a-f0-9]{8,64}$/.test(marker.snapshotId) || typeof marker.snapshotPath !== 'string'
      || !marker.snapshotPath.startsWith('/') || marker.snapshotPath.split('/').includes('..')
      || typeof marker.capturedAt !== 'string' || typeof marker.verifiedAt !== 'string') {
      throw new Error('invalid_marker');
    }
    const capturedAt = Date.parse(marker.capturedAt);
    const verifiedAt = Date.parse(marker.verifiedAt);
    const now = Date.now();
    if (!Number.isFinite(capturedAt) || !Number.isFinite(verifiedAt)
      || capturedAt > verifiedAt || verifiedAt > now) throw new Error('invalid_marker');
    if (BigInt(now - capturedAt) > maxAge * BigInt(1000)) throw new Error('stale_backup');
    console.log(`Backup monitor passed: snapshot ${marker.snapshotId} is within the configured freshness limit.`);
    return;
  } catch (error) {
    reason = error instanceof Error && [
      'invalid_configuration', 'invalid_marker', 'missing_marker', 'stale_backup',
    ].includes(error.message) ? error.message
      : error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 'missing_marker'
        : 'monitor_check_failed';
  }

  try {
    await sendAlert(reason);
  } catch {
    console.error(`Backup monitor failed (${reason}); local alert delivery failed.`);
    process.exitCode = 1;
    return;
  }
  console.error(`Backup monitor failed (${reason}).`);
  process.exitCode = 1;
}

await main();
