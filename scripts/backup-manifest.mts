import { lstat, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { backupFileIntegrity } from './backup-file-integrity.mts';

type BackupFile = { name: string; bytes: number; sha256: string };
export type DatabaseMetadata = {
  name: string;
  owner: string;
  acl: string | null;
  aclEntries?: { grantee: string | null; grantor: string; privilege: 'CREATE' | 'CONNECT' | 'TEMPORARY'; grantable: boolean }[];
  settings: { role: string | null; values: string[] }[];
};
type BackupManifest = {
  format: 1 | 2; capturedAt?: string; completedAt: string; files: BackupFile[];
  databaseMetadata?: DatabaseMetadata;
};

export async function readBackupManifest(directory: string) {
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
  const metadata = manifest.databaseMetadata;
  if (metadata !== undefined && (!metadata || typeof metadata.name !== 'string' || !metadata.name
    || typeof metadata.owner !== 'string' || !metadata.owner
    || (metadata.acl !== null && typeof metadata.acl !== 'string')
    || (metadata.aclEntries !== undefined && (!Array.isArray(metadata.aclEntries) || metadata.aclEntries.some(entry =>
      !entry || (entry.grantee !== null && (typeof entry.grantee !== 'string' || !entry.grantee))
      || typeof entry.grantor !== 'string' || !entry.grantor
      || !['CREATE', 'CONNECT', 'TEMPORARY'].includes(entry.privilege)
      || typeof entry.grantable !== 'boolean')))
    || !Array.isArray(metadata.settings) || metadata.settings.some(setting =>
      !setting || (setting.role !== null && (typeof setting.role !== 'string' || !setting.role))
      || !Array.isArray(setting.values) || setting.values.some(value => typeof value !== 'string')))) {
    throw new Error('Invalid backup database metadata');
  }
  const completed = Date.parse(manifest.completedAt);
  if (!Number.isFinite(completed) || completed > Date.now()) {
    throw new Error('Backup completion time is invalid or in the future');
  }
  let captured = completed;
  if (manifest.capturedAt !== undefined) {
    if (typeof manifest.capturedAt !== 'string') throw new Error('Backup capture time is invalid');
    captured = Date.parse(manifest.capturedAt);
    if (!Number.isFinite(captured) || captured > completed) throw new Error('Backup capture time is invalid');
  }
  const validated: BackupManifest = {
    format: manifest.format, completedAt: manifest.completedAt,
    capturedAt: manifest.capturedAt, files: manifest.files, databaseMetadata: metadata,
  };
  return { manifest: validated, captured };
}

export async function verifyBackupFiles(directory: string, manifest: BackupManifest) {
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
    if (!file.isFile() || file.isSymbolicLink() || file.size !== entry.bytes) {
      throw new Error(`Backup integrity check failed for ${entry.name}`);
    }
    const integrity = await backupFileIntegrity(path);
    if (integrity.bytes !== entry.bytes || integrity.sha256 !== entry.sha256) {
      throw new Error(`Backup integrity check failed for ${entry.name}`);
    }
  }
  const required = manifest.format === 1
    ? ['globals.sql', 'database.dump', 'garage.tar']
    : ['globals.sql', 'database.dump', 'icons.json'];
  if (required.some(name => !names.has(name))) {
    throw new Error('Backup manifest is missing a required artifact');
  }
}
