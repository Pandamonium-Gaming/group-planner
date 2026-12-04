import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { validateGroupIcon } from '../src/server/groups/icon-validation.ts';
import { validateIconMigrationSource } from './migrate-group-icons.mts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export type IconTransferEntry = {
  groupId: string;
  oldUrlSha256: string;
  sourceObjectPath: string;
  version: string;
  objectKey: string;
  fileName: string;
  contentType: string;
  byteLength: number;
  sha256: string;
};

export type UnchangedIconReference = {
  groupId: string;
  urlSha256: string;
  reason: 'already-standalone' | 'external-url';
};

export type IconTransferManifest = {
  formatVersion: 1;
  sourceProject: string;
  sourceUrl: string;
  sourceBucket: string;
  createdAt: string;
  entries: IconTransferEntry[];
  unchanged: UnchangedIconReference[];
};

export function sha256(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function standaloneIconUrl(groupId: string, version: string) {
  return `/api/group/icons?group_id=${encodeURIComponent(groupId)}&v=${version}`;
}

function isWithin(parent: string, candidate: string) {
  const path = relative(parent, candidate);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function validateIdAndVersion(groupId: unknown, version: unknown): asserts groupId is string {
  if (typeof groupId !== 'string' || !UUID_PATTERN.test(groupId)
    || typeof version !== 'string' || !UUID_PATTERN.test(version)) {
    throw new Error('Icon transfer entries must use UUID group IDs and versions');
  }
}

export async function beginIconTransferBundle(directory: string, protectedRoot: string) {
  const destination = resolve(directory);
  const root = resolve(protectedRoot);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error('Icon transfer backup directory must be a regular directory');
  }
  const realRoot = await realpath(root);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const realParent = await realpath(dirname(destination));
  const resolvedDestination = resolve(realParent, basename(destination));
  if (!isWithin(realRoot, resolvedDestination)) {
    throw new Error('Icon transfer export must be written under the protected backup directory');
  }
  try {
    await lstat(destination);
    throw new Error('Icon transfer bundle destination already exists');
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code !== 'ENOENT') throw error;
  }

  const temporary = `${destination}.partial-${randomUUID()}`;
  await mkdir(resolve(temporary, 'objects'), { recursive: true, mode: 0o700 });
  const entries: IconTransferEntry[] = [];
  let completed = false;
  return {
    async addObject(input: {
      groupId: string;
      oldUrl: string;
      sourceObjectPath: string;
      version: string;
      contentType: string;
      bytes: Buffer;
    }) {
      if (completed) throw new Error('Icon transfer bundle is already complete');
      validateIdAndVersion(input.groupId, input.version);
      if (!input.sourceObjectPath || input.sourceObjectPath.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('Icon transfer entry has an invalid source object path');
      }
      validateGroupIcon(input.bytes, input.contentType);
      const digest = sha256(input.bytes);
      const fileName = `${input.groupId}-${digest}`;
      await writeFile(resolve(temporary, 'objects', fileName), input.bytes, { flag: 'wx', mode: 0o600 });
      const entry: IconTransferEntry = {
        groupId: input.groupId,
        oldUrlSha256: sha256(input.oldUrl),
        sourceObjectPath: input.sourceObjectPath,
        version: input.version,
        objectKey: `${input.groupId}/icon/${input.version}`,
        fileName,
        contentType: input.contentType,
        byteLength: input.bytes.length,
        sha256: digest,
      };
      entries.push(entry);
      return entry;
    },
    async finish(metadata: {
      sourceProject: string;
      sourceUrl: string;
      sourceBucket: string;
      unchanged: UnchangedIconReference[];
    }) {
      if (completed) throw new Error('Icon transfer bundle is already complete');
      validateIconMigrationSource(metadata.sourceUrl, metadata.sourceProject);
      const groupIds = new Set<string>();
      for (const reference of [...entries, ...metadata.unchanged]) {
        if (!UUID_PATTERN.test(reference.groupId) || groupIds.has(reference.groupId)) {
          throw new Error('Icon transfer manifest contains an invalid or duplicate group ID');
        }
        groupIds.add(reference.groupId);
      }
      for (const reference of metadata.unchanged) {
        if (!SHA256_PATTERN.test(reference.urlSha256)
          || !['already-standalone', 'external-url'].includes(reference.reason)) {
          throw new Error('Icon transfer manifest contains an invalid unchanged reference');
        }
      }
      if (!metadata.sourceBucket || /[\\/\0]/.test(metadata.sourceBucket)) {
        throw new Error('Icon transfer manifest has an invalid source bucket');
      }
      const manifest: IconTransferManifest = {
        formatVersion: 1,
        ...metadata,
        createdAt: new Date().toISOString(),
        entries,
      };
      await writeFile(resolve(temporary, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
        flag: 'wx', mode: 0o600,
      });
      await rename(temporary, destination);
      completed = true;
      return manifest;
    },
    async abort() {
      if (!completed) await rm(temporary, { recursive: true, force: true });
    },
  };
}

function assertEntry(value: unknown): asserts value is IconTransferEntry {
  if (!value || typeof value !== 'object') throw new Error('Icon transfer manifest contains an invalid entry');
  const entry = value as Record<string, unknown>;
  validateIdAndVersion(entry.groupId, entry.version);
  if (typeof entry.oldUrlSha256 !== 'string' || !SHA256_PATTERN.test(entry.oldUrlSha256)
    || typeof entry.sourceObjectPath !== 'string'
    || !entry.sourceObjectPath || entry.sourceObjectPath.split('/').some(part => !part || part === '.' || part === '..')
    || entry.objectKey !== `${entry.groupId}/icon/${entry.version}`
    || entry.fileName !== `${entry.groupId}-${entry.sha256}`
    || typeof entry.fileName !== 'string'
    || typeof entry.contentType !== 'string'
    || typeof entry.byteLength !== 'number' || !Number.isSafeInteger(entry.byteLength) || entry.byteLength < 1
    || typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
    throw new Error('Icon transfer manifest contains an invalid entry');
  }
}

export async function readIconTransferBundle(directory: string) {
  const root = resolve(directory);
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Icon transfer bundle must be a regular directory');
  const objectsPath = resolve(root, 'objects');
  const objectsInfo = await lstat(objectsPath);
  if (!objectsInfo.isDirectory() || objectsInfo.isSymbolicLink()) throw new Error('Icon transfer objects must be a regular directory');
  const manifestPath = resolve(root, 'manifest.json');
  const manifestInfo = await lstat(manifestPath);
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink() || manifestInfo.size > 10 * 1024 * 1024) {
    throw new Error('Icon transfer manifest must be a regular file no larger than 10 MB');
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Partial<IconTransferManifest>;
  if (manifest.formatVersion !== 1 || typeof manifest.sourceProject !== 'string'
    || typeof manifest.sourceUrl !== 'string' || typeof manifest.sourceBucket !== 'string'
    || typeof manifest.createdAt !== 'string' || !Array.isArray(manifest.entries)
    || !Array.isArray(manifest.unchanged)) {
    throw new Error('Unsupported or invalid icon transfer manifest');
  }
  validateIconMigrationSource(manifest.sourceUrl, manifest.sourceProject);
  if (!manifest.sourceBucket || /[\\/\0]/.test(manifest.sourceBucket)
    || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw new Error('Icon transfer manifest metadata is invalid');
  }

  const groupIds = new Set<string>();
  const entries = new Map<string, Buffer>();
  for (const entryValue of manifest.entries) {
    assertEntry(entryValue);
    if (groupIds.has(entryValue.groupId)) throw new Error('Icon transfer manifest contains duplicate group IDs');
    groupIds.add(entryValue.groupId);
    const objectPath = resolve(objectsPath, entryValue.fileName);
    if (dirname(objectPath) !== objectsPath) throw new Error('Icon transfer object path is invalid');
    const info = await lstat(objectPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== entryValue.byteLength) {
      throw new Error(`Icon transfer object ${entryValue.fileName} has an invalid file type or size`);
    }
    const bytes = await readFile(objectPath);
    if (sha256(bytes) !== entryValue.sha256) throw new Error(`Icon transfer object ${entryValue.fileName} failed checksum verification`);
    validateGroupIcon(bytes, entryValue.contentType);
    entries.set(entryValue.groupId, bytes);
  }
  for (const reference of manifest.unchanged) {
    if (!reference || typeof reference !== 'object'
      || !UUID_PATTERN.test(reference.groupId) || groupIds.has(reference.groupId)
      || !SHA256_PATTERN.test(reference.urlSha256)
      || !['already-standalone', 'external-url'].includes(reference.reason)) {
      throw new Error('Icon transfer manifest contains an invalid unchanged reference');
    }
    groupIds.add(reference.groupId);
  }
  const objectFiles = (await readdir(objectsPath)).sort();
  const expectedFiles = manifest.entries.map(entry => entry.fileName).sort();
  if (JSON.stringify(objectFiles) !== JSON.stringify(expectedFiles)) {
    throw new Error('Icon transfer bundle contains missing or unexpected object files');
  }
  return { manifest: manifest as IconTransferManifest, entries };
}
