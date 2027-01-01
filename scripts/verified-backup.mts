import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { backupFileIntegrity } from './backup-file-integrity.mts';
import { exportLocalDatabaseBackup } from './online-backup-export.mts';

export function backupCommand(program: string, args: string[], env: NodeJS.ProcessEnv, label: string) {
  const result = spawnSync(program, args, { env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${label} failed`, { cause: result.error });
  if (result.status !== 0) {
    const wrongPassword = label === 'Restic fixture upload'
      && /wrong password|no key found/i.test(`${result.stdout}\n${result.stderr}`);
    throw new Error(`${label} failed (exit ${result.status}${wrongPassword ? '; wrong password or no key found' : ''})`);
  }
  return result.stdout;
}

export function resticSnapshotPath(path: string) {
  return process.platform === 'win32' && /^[a-z]:\\/i.test(path)
    ? `/${path.replace(':', '').replaceAll('\\', '/')}`
    : path;
}

export async function privateBackupRoot(value: string) {
  if (!isAbsolute(value)) throw new Error('Backup state directory must be absolute');
  const root = resolve(value);
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(root) !== root
    || process.platform === 'win32' || (info.mode & 0o077) !== 0
    || (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
    throw new Error('Backup state directory must be a private, owned Linux directory without symlinks');
  }
  return root;
}

function snapshotId(output: string, label: string) {
  const summaries = output.trim().split(/\r?\n/).map(line => JSON.parse(line) as {
    message_type?: string; snapshot_id?: string;
  }).filter(line => line.message_type === 'summary');
  const id = summaries[0]?.snapshot_id;
  if (summaries.length !== 1 || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) {
    throw new Error(`${label} did not report a full snapshot ID`);
  }
  return id;
}

type Options = {
  root: string;
  binary: string;
  resticEnv: NodeJS.ProcessEnv;
  markerEnv?: NodeJS.ProcessEnv;
  markerName: string;
  fixture?: boolean;
  exportBackup: (destination: string) => Promise<void>;
  readiness: (directory: string) => Promise<void>;
};

export async function runVerifiedBackup(options: Options) {
  const { root, binary, resticEnv, markerName, exportBackup, readiness } = options;
  const label = options.fixture ? 'Restic fixture' : 'Restic backup';
  const lockPath = join(root, 'daily-run.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  try {
    const successPath = join(root, markerName);
    try {
      const existing = await lstat(successPath);
      if (!existing.isFile() || existing.isSymbolicLink()) throw new Error('Daily success marker must be a regular file');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }

    const stage = await mkdtemp(join(root, 'daily-stage-'));
    let success: { format: 1; snapshotId: string; snapshotPath: string; capturedAt: string; verifiedAt: string };
    try {
      const source = join(stage, 'snapshot');
      const restored = join(stage, 'restored');
      await exportBackup(source);
      await readiness(source);
      const output = backupCommand(binary, ['--no-cache', 'backup', '--json', '--tag', 'gp-recovery-anchor', source],
        resticEnv, `${label} upload`);
      const dataSnapshotId = snapshotId(output, `${label} upload`);
      backupCommand(binary, ['--no-cache', 'check', '--read-data'], resticEnv, `${label} repository verification`);
      const dataSnapshotPath = resticSnapshotPath(source);
      backupCommand(binary, ['--no-cache', 'restore', `${dataSnapshotId}:${dataSnapshotPath}`, '--target', restored,
        '--verify'], resticEnv, `${label} restore verification`);
      await readiness(restored);
      for (const name of ['globals.sql', 'database.dump', 'icons.json', 'manifest.json']) {
        const original = await backupFileIntegrity(join(source, name));
        const recovered = await backupFileIntegrity(join(restored, name));
        if (original.bytes !== recovered.bytes || original.sha256 !== recovered.sha256) {
          throw new Error(`Restic restored backup differs: ${name}`);
        }
      }
      const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')) as {
        capturedAt?: unknown; completedAt?: unknown;
      };
      if (typeof manifest.capturedAt !== 'string' || typeof manifest.completedAt !== 'string'
        || !Number.isFinite(Date.parse(manifest.capturedAt)) || !Number.isFinite(Date.parse(manifest.completedAt))
        || Date.parse(manifest.capturedAt) > Date.parse(manifest.completedAt)) {
        throw new Error('Backup snapshot time is invalid');
      }
      success = { format: 1, snapshotId: dataSnapshotId, snapshotPath: dataSnapshotPath,
        capturedAt: manifest.capturedAt, verifiedAt: new Date().toISOString() };
      const markerSource = join(stage, 'verified-marker');
      const markerRestore = join(stage, 'verified-marker-restored');
      await mkdir(markerSource);
      const markerContent = JSON.stringify(success);
      await writeFile(join(markerSource, 'verified.json'), markerContent, { flag: 'wx', mode: 0o600 });
      const markerOutput = backupCommand(binary, ['--no-cache', 'backup', '--json',
        '--tag', 'gp-verified-marker,gp-recovery-anchor', markerSource], options.markerEnv ?? resticEnv,
      `${label} marker publication`);
      const markerId = snapshotId(markerOutput, `${label} marker publication`);
      backupCommand(binary, ['--no-cache', 'restore', `${markerId}:${resticSnapshotPath(markerSource)}`, '--target',
        markerRestore, '--verify'], resticEnv, `${label} marker verification`);
      if (await readFile(join(markerRestore, 'verified.json'), 'utf8') !== markerContent) {
        throw new Error('Restic restored backup marker differs');
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    const temporary = join(root, `.daily-success-${randomUUID()}.tmp`);
    let written = false;
    try {
      const file = await open(temporary, 'wx', 0o600);
      written = true;
      try {
        await file.writeFile(JSON.stringify(success));
      } finally {
        await file.close();
      }
      await rename(temporary, successPath);
      written = false;
    } finally {
      if (written) await unlink(temporary);
    }
    return success;
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export async function runLocalVerifiedBackup(options: {
  root: string;
  binary: string;
  resticEnv: NodeJS.ProcessEnv;
  markerEnv?: NodeJS.ProcessEnv;
  markerName: string;
  fixture?: boolean;
  databaseUrl: string;
  storageEndpoint: string;
  storageAccessKey: string;
  storageSecretKey: string;
  minFreeBytes: string;
}) {
  const storage = new S3Client({
    endpoint: options.storageEndpoint, region: 'garage', forcePathStyle: true,
    credentials: { accessKeyId: options.storageAccessKey, secretAccessKey: options.storageSecretKey },
  });
  try {
    return await runVerifiedBackup({
      ...options,
      exportBackup: destination => exportLocalDatabaseBackup({
        destination, databaseUrl: options.databaseUrl, storage, bucket: 'group-icons',
      }),
      readiness: async directory => {
        backupCommand(process.execPath, [resolve('scripts', 'check-backup-readiness.mts')], {
          ...options.resticEnv, BACKUP_DIRECTORY: directory, BACKUP_CAPACITY_PATH: options.root,
          BACKUP_MAX_AGE_SECONDS: options.fixture ? '3600' : '86400', BACKUP_MIN_FREE_BYTES: options.minFreeBytes,
        }, 'Backup integrity check');
      },
    });
  } finally {
    storage.destroy();
  }
}
