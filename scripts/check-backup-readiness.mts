import { statfs } from 'node:fs/promises';
import { readBackupManifest, verifyBackupFiles } from './backup-manifest.mts';

function requiredInteger(name: string) {
  const value = process.env[name];
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error(`${name} must be a positive integer`);
  return BigInt(value);
}

async function main() {
  const directory = process.env.BACKUP_DIRECTORY;
  const capacityPath = process.env.BACKUP_CAPACITY_PATH;
  if (!directory || !capacityPath) throw new Error('BACKUP_DIRECTORY and BACKUP_CAPACITY_PATH are required');
  const maxAge = requiredInteger('BACKUP_MAX_AGE_SECONDS');
  const minFree = requiredInteger('BACKUP_MIN_FREE_BYTES');
  const { manifest, captured } = await readBackupManifest(directory);
  const now = Date.now();
  if (manifest.capturedAt === undefined && manifest.format === 2) {
    console.warn('Backup manifest has no snapshot time; freshness is based on completion and may underestimate data loss.');
  }
  if (BigInt(now - captured) > maxAge * BigInt(1000)) throw new Error('Backup exceeds the configured maximum age');
  await verifyBackupFiles(directory, manifest);
  const filesystem = await statfs(capacityPath, { bigint: true });
  const free = filesystem.bavail * filesystem.bsize;
  if (free < minFree) throw new Error(`Available capacity ${free} bytes is below the configured minimum`);
  console.log(`Backup readiness passed: ${manifest.files.length} verified files; ${free} bytes available.`);
}

await main();
