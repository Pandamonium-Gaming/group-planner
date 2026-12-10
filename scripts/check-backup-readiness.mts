import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, statfs } from 'node:fs/promises';
import { basename, join } from 'node:path';

type BackupFile = { name: string; bytes: number; sha256: string };
type BackupManifest = { format: 1 | 2; capturedAt?: string; completedAt: string; files: BackupFile[] };

function requiredInteger(name: string) {
  const value = process.env[name];
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error(`${name} must be a positive integer`);
  return BigInt(value);
}

async function hashFile(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  const directory = process.env.BACKUP_DIRECTORY;
  const capacityPath = process.env.BACKUP_CAPACITY_PATH;
  if (!directory || !capacityPath) throw new Error('BACKUP_DIRECTORY and BACKUP_CAPACITY_PATH are required');
  const maxAge = requiredInteger('BACKUP_MAX_AGE_SECONDS');
  const minFree = requiredInteger('BACKUP_MIN_FREE_BYTES');
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Backup directory must be a regular directory');
  const manifestPath = join(directory, 'manifest.json');
  const manifestInfo = await lstat(manifestPath);
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink() || manifestInfo.size > 1024 * 1024) {
    throw new Error('Backup manifest must be a regular file no larger than 1 MB');
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Partial<BackupManifest>;
  if ((manifest.format !== 1 && manifest.format !== 2) || typeof manifest.completedAt !== 'string'
    || !Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('Invalid backup manifest');
  }
  const completed = Date.parse(manifest.completedAt);
  const now = Date.now();
  if (!Number.isFinite(completed) || completed > now) throw new Error('Backup completion time is invalid or in the future');
  let captured = completed;
  if (manifest.capturedAt !== undefined) {
    if (typeof manifest.capturedAt !== 'string') throw new Error('Backup capture time is invalid');
    captured = Date.parse(manifest.capturedAt);
    if (!Number.isFinite(captured) || captured > completed) throw new Error('Backup capture time is invalid');
  } else if (manifest.format === 2) {
    console.warn('Backup manifest has no snapshot time; freshness is based on completion and may underestimate data loss.');
  }
  if (BigInt(now - captured) > maxAge * BigInt(1000)) throw new Error('Backup exceeds the configured maximum age');
  const names = new Set<string>();
  for (const entry of manifest.files) {
    if (!entry || typeof entry.name !== 'string' || entry.name !== basename(entry.name)
      || entry.name === '.' || entry.name === '..' || /[\\/\0]/.test(entry.name)
      || entry.name === 'manifest.json' || names.has(entry.name)
      || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error('Invalid backup file entry');
    }
    names.add(entry.name);
    const path = join(directory, entry.name);
    const file = await lstat(path);
    if (!file.isFile() || file.isSymbolicLink() || file.size !== entry.bytes
      || await hashFile(path) !== entry.sha256) {
      throw new Error(`Backup integrity check failed for ${entry.name}`);
    }
  }
  const required = manifest.format === 1
    ? ['globals.sql', 'database.dump', 'garage.tar']
    : ['globals.sql', 'database.dump', 'icons.json'];
  if (required.some(name => !names.has(name))) {
    throw new Error('Backup manifest is missing a required artifact');
  }
  const filesystem = await statfs(capacityPath, { bigint: true });
  const free = filesystem.bavail * filesystem.bsize;
  if (free < minFree) throw new Error(`Available capacity ${free} bytes is below the configured minimum`);
  console.log(`Backup readiness passed: ${manifest.files.length} verified files; ${free} bytes available.`);
}

await main();
