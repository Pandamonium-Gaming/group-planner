import { lstat, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

type Marker = {
  format: 1;
  snapshotId: string;
  snapshotPath: string;
  capturedAt: string;
  verifiedAt: string;
};

type AlertEnvironment = {
  BACKUP_ALERT_URL?: string;
  BACKUP_ALERT_FORMAT?: string;
  BACKUP_ALERT_ALLOW_DISCORD?: string;
};

function positiveSeconds(name: string) {
  const value = process.env[name];
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error('invalid_configuration');
  return BigInt(value);
}

export async function sendAlert(
  reason: string,
  env: AlertEnvironment = {
    BACKUP_ALERT_URL: process.env.BACKUP_ALERT_URL,
    BACKUP_ALERT_FORMAT: process.env.BACKUP_ALERT_FORMAT,
    BACKUP_ALERT_ALLOW_DISCORD: process.env.BACKUP_ALERT_ALLOW_DISCORD,
  },
  transport: typeof fetch = fetch,
) {
  const value = env.BACKUP_ALERT_URL;
  if (!value) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid_alert_endpoint');
  }
  const address = url.hostname.replace(/^\[|\]$/g, '');
  const loopback = address === 'localhost' || (isIP(address) === 4 && address.startsWith('127.'))
    || address === '::1';
  const localEndpoint = loopback && url.protocol === 'http:' && !url.username && !url.password
    && url.pathname === '/backup-alert' && !url.search && !url.hash;
  const discordEndpoint = env.BACKUP_ALERT_ALLOW_DISCORD === '1'
    && env.BACKUP_ALERT_FORMAT === 'discord'
    && /^https:\/\/discord\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(value);
  if (!localEndpoint && !discordEndpoint) {
    throw new Error('alert_endpoint_must_be_loopback');
  }
  const format = env.BACKUP_ALERT_FORMAT ?? 'event';
  if (format !== 'event' && format !== 'discord') throw new Error('invalid_alert_format');
  const body = format === 'discord'
    ? { content: `Backup monitor failed: ${reason}.` }
    : { event: 'backup_monitor_failure', reason, observedAt: new Date().toISOString() };
  let response: Response;
  try {
    response = await transport(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error('alert_delivery_timeout');
    }
    throw new Error('alert_delivery_request_failed');
  }
  await response.body?.cancel().catch(() => { throw new Error('alert_delivery_request_failed'); });
  if (response.status < 200 || response.status >= 300) throw new Error(`alert_delivery_http_${response.status}`);
}

async function main() {
  let reason: string | undefined;
  try {
    if (process.argv.slice(2).includes('--run-failure')) throw new Error('backup_run_failed');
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
      'backup_run_failed', 'invalid_configuration', 'invalid_marker', 'missing_marker', 'stale_backup',
    ].includes(error.message) ? error.message
      : error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 'missing_marker'
        : 'monitor_check_failed';
  }

  try {
    if (!process.env.BACKUP_ALERT_URL) {
      throw new Error('alert_endpoint_not_configured');
    }
    await sendAlert(reason);
  } catch (error) {
    const code = error instanceof Error && /^(?:invalid_alert_endpoint|alert_endpoint_not_configured|alert_endpoint_must_be_loopback|invalid_alert_format|alert_delivery_timeout|alert_delivery_request_failed|alert_delivery_http_[1-5][0-9]{2})$/.test(error.message)
      ? error.message : 'alert_delivery_failed';
    const destination = process.env.BACKUP_ALERT_ALLOW_DISCORD === '1'
      && process.env.BACKUP_ALERT_URL?.startsWith('https://discord.com/') ? 'Discord' : 'local';
    console.error(`Backup monitor failed (${reason}); ${destination} alert delivery failed (${code}).`);
    process.exitCode = 1;
    return;
  }
  console.error(`Backup monitor failed (${reason}).`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
