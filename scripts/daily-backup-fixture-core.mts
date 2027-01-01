import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { readBackupManifest, verifyBackupFiles } from './backup-manifest.mts';
import { planExpiredBackupPairs, type VerifiedBackupMarker } from './backup-retention-plan.mts';
import { resticSnapshotPath as snapshotPath, runLocalVerifiedBackup } from './verified-backup.mts';

type MarkerName = 'daily-last-success.json' | 'r2-daily-last-success.json';

async function assertDailyFixture(root: string, resticEnv: NodeJS.ProcessEnv, markerName: MarkerName) {
  const database = new URL(process.env.APP_DATABASE_URL ?? 'http://invalid');
  const endpoint = new URL(process.env.S3_ENDPOINT ?? 'http://invalid');
  const repositoryValue = resticEnv.RESTIC_REPOSITORY;
  if (!repositoryValue?.startsWith('s3:')) throw new Error('Invalid fixture repository');
  const repository = new URL(repositoryValue.slice(3));
  const rootInfo = await lstat(root);
  const local = markerName === 'daily-last-success.json'
    && repository.origin === endpoint.origin
    && /^\/backup-fixtures\/daily-[a-f0-9]{32}$/.test(repository.pathname)
    && resticEnv.AWS_DEFAULT_REGION === 'garage';
  const account = process.env.GP_R2_TEST_ACCOUNT_ID;
  const bucket = process.env.GP_R2_TEST_BUCKET;
  const remote = markerName === 'r2-daily-last-success.json' && process.env.GP_R2_REHEARSAL === '1'
    && !!account && /^[a-f0-9]{32}$/.test(account)
    && !!bucket && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
    && repository.origin === `https://${account}.r2.cloudflarestorage.com`
    && new RegExp(`^/${bucket.replaceAll('.', '\\.')}/gp-daily-rehearsal-[a-f0-9-]{36}/$`).test(repository.pathname)
    && resticEnv.AWS_DEFAULT_REGION === 'auto'
    && resticEnv.AWS_ACCESS_KEY_ID === process.env.GP_R2_TEST_ACCESS_KEY
    && resticEnv.AWS_SECRET_ACCESS_KEY === process.env.GP_R2_TEST_SECRET_KEY;
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()
    || !/^group-planner-recovery-[a-f0-9]{32}$/.test(basename(root))
    || await realpath(dirname(root)) !== await realpath(tmpdir())
    || !['postgres:', 'postgresql:'].includes(database.protocol)
    || !['localhost', '127.0.0.1'].includes(database.hostname)
    || database.pathname !== '/group_planner_rehearsal_validation' || database.search || database.hash
    || endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
    || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
    || process.env.S3_REGION !== 'garage' || process.env.S3_BUCKET !== 'group-icons'
    || !process.env.S3_ACCESS_KEY || !process.env.S3_SECRET_KEY
    || repository.username || repository.password || repository.search || repository.hash
    || !resticEnv.RESTIC_PASSWORD || !resticEnv.AWS_ACCESS_KEY_ID || !resticEnv.AWS_SECRET_ACCESS_KEY
    || (!local && !remote)) {
    throw new Error('Daily backup core requires a disposable local source and fixture repository');
  }
}

function command(program: string, args: string[], env: NodeJS.ProcessEnv, label: string) {
  const result = spawnSync(program, args, { env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${label} failed`, { cause: result.error });
  if (result.status !== 0) {
    const wrongPassword = label === 'Restic fixture upload'
      && /wrong password|no key found/i.test(`${result.stdout}\n${result.stderr}`);
    throw new Error(`${label} failed (exit ${result.status}${wrongPassword ? '; wrong password or no key found' : ''})`);
  }
  return result.stdout;
}

function markerSnapshot(snapshot: unknown) {
  if (typeof snapshot !== 'object' || snapshot === null
    || !('id' in snapshot) || typeof snapshot.id !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.id)
    || !('time' in snapshot) || typeof snapshot.time !== 'string' || !Number.isFinite(Date.parse(snapshot.time))
    || !('paths' in snapshot) || !Array.isArray(snapshot.paths) || snapshot.paths.length !== 1
    || typeof snapshot.paths[0] !== 'string') {
    throw new Error('Invalid fixture recovery marker snapshot');
  }
  const path = snapshotPath(snapshot.paths[0]);
  if (!path.startsWith('/') || path.split('/').includes('..') || /[\0\r\n]/.test(path)) {
    throw new Error('Invalid fixture recovery marker path');
  }
  return { id: snapshot.id, time: snapshot.time, path };
}

async function readFixtureMarker(markerTarget: string) {
  const markerPath = join(markerTarget, 'verified.json');
  const markerInfo = await lstat(markerPath);
  if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 16 * 1024) {
    throw new Error('Invalid fixture recovery marker');
  }
  const marker = JSON.parse(await readFile(markerPath, 'utf8')) as {
    format?: unknown; snapshotId?: unknown; snapshotPath?: unknown; capturedAt?: unknown; verifiedAt?: unknown;
  };
  if (marker.format !== 1 || typeof marker.snapshotId !== 'string' || !/^[a-f0-9]{8,64}$/.test(marker.snapshotId)
    || typeof marker.snapshotPath !== 'string' || !marker.snapshotPath.startsWith('/')
    || marker.snapshotPath.split('/').includes('..') || /[\0\r\n]/.test(marker.snapshotPath)
    || typeof marker.capturedAt !== 'string' || typeof marker.verifiedAt !== 'string'
    || !Number.isFinite(Date.parse(marker.capturedAt)) || !Number.isFinite(Date.parse(marker.verifiedAt))
    || Date.parse(marker.capturedAt) > Date.parse(marker.verifiedAt) || Date.parse(marker.verifiedAt) > Date.now()) {
    throw new Error('Invalid fixture recovery marker');
  }
  return { snapshotId: marker.snapshotId, snapshotPath: marker.snapshotPath,
    capturedAt: marker.capturedAt, verifiedAt: marker.verifiedAt };
}

export async function runDailyBackupFixture(
  root: string, binary: string, resticEnv: NodeJS.ProcessEnv, markerName: MarkerName,
  rejectMarkerForTest = false,
) {
  await assertDailyFixture(root, resticEnv, markerName);
  const { APP_DATABASE_URL, S3_ENDPOINT, S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
  if (!APP_DATABASE_URL || !S3_ENDPOINT || !S3_ACCESS_KEY || !S3_SECRET_KEY) {
    throw new Error('Disposable backup source settings are required');
  }
  const success = await runLocalVerifiedBackup({
    root, binary, resticEnv, markerName, fixture: true,
    markerEnv: rejectMarkerForTest ? { ...resticEnv, RESTIC_PASSWORD: randomBytes(32).toString('hex') } : resticEnv,
    databaseUrl: APP_DATABASE_URL, storageEndpoint: S3_ENDPOINT, storageAccessKey: S3_ACCESS_KEY,
    storageSecretKey: S3_SECRET_KEY, minFreeBytes: '1',
  });
  console.log(`Disposable daily backup verified: snapshot ${success.snapshotId}.`);
}

export async function recoverDailyBackupFixture(root: string, binary: string, resticEnv: NodeJS.ProcessEnv) {
  await assertDailyFixture(root, resticEnv, 'daily-last-success.json');
  await recoverVerifiedBackup(root, binary, resticEnv);
}

export async function recoverVerifiedBackup(root: string, binary: string, resticEnv: NodeJS.ProcessEnv) {
  const lockPath = join(root, 'daily-run.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  try {
    await recoverDailyFixtureLocked(root, binary, resticEnv);
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

async function recoverDailyFixtureLocked(root: string, binary: string, resticEnv: NodeJS.ProcessEnv) {
  const output = command(binary, ['--no-cache', 'snapshots', '--json', '--tag', 'gp-verified-marker'],
    resticEnv, 'Restic fixture marker listing');
  const snapshots: unknown = JSON.parse(output);
  if (!Array.isArray(snapshots) || snapshots.length === 0) throw new Error('No fixture recovery marker is available');
  const candidates = snapshots.map(markerSnapshot).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  if (candidates.length > 1 && Date.parse(candidates[0].time) === Date.parse(candidates[1].time)) {
    throw new Error('Fixture recovery marker order is ambiguous');
  }
  const markerTarget = join(root, 'daily-recovered-marker');
  const dataTarget = join(root, 'daily-recovered');
  await mkdir(dataTarget);
  await mkdir(markerTarget);
  const selected = candidates[0];
  command(binary, ['--no-cache', 'restore', `${selected.id}:${selected.path}`, '--target', markerTarget, '--verify'],
    resticEnv, 'Restic fixture marker recovery');
  const marker = await readFixtureMarker(markerTarget);
  command(binary, ['--no-cache', 'restore', `${marker.snapshotId}:${marker.snapshotPath}`, '--target', dataTarget, '--verify'],
    resticEnv, 'Restic fixture data recovery');
  const { manifest } = await readBackupManifest(dataTarget);
  if (manifest.format !== 2 || manifest.capturedAt !== marker.capturedAt) {
    throw new Error('Fixture recovery marker does not match the backup manifest');
  }
  await verifyBackupFiles(dataTarget, manifest);
  console.log(`Recovered verified snapshot ${marker.snapshotId}.`);
}

export async function planDailyBackupRetentionFixture(root: string, binary: string, resticEnv: NodeJS.ProcessEnv) {
  await assertDailyFixture(root, resticEnv, 'daily-last-success.json');
  return planVerifiedBackupRetention(root, binary, resticEnv);
}

export async function planVerifiedBackupRetention(root: string, binary: string, resticEnv: NodeJS.ProcessEnv) {
  const lockPath = join(root, 'daily-run.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  try {
    return await planDailyBackupRetentionLocked(root, binary, resticEnv);
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

async function planDailyBackupRetentionLocked(root: string, binary: string, resticEnv: NodeJS.ProcessEnv) {
  const output = command(binary, ['--no-cache', 'snapshots', '--json'], resticEnv, 'Restic fixture snapshot listing');
  const snapshots: unknown = JSON.parse(output);
  if (!Array.isArray(snapshots)) throw new Error('Invalid fixture snapshot inventory');
  const ids: string[] = [];
  const candidates: ReturnType<typeof markerSnapshot>[] = [];
  for (const value of snapshots) {
    const snapshot: unknown = value;
    if (typeof snapshot !== 'object' || snapshot === null || !('id' in snapshot)
      || typeof snapshot.id !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.id)) {
      throw new Error('Invalid fixture snapshot inventory');
    }
    const tags = 'tags' in snapshot ? snapshot.tags : undefined;
    if (tags != null && (!Array.isArray(tags) || tags.some((tag: unknown) => typeof tag !== 'string'))) {
      throw new Error('Invalid fixture snapshot inventory');
    }
    ids.push(snapshot.id);
    if (Array.isArray(tags) && tags.includes('gp-verified-marker')) {
      candidates.push(markerSnapshot(snapshot));
    }
  }
  const stage = await mkdtemp(join(root, 'retention-plan-'));
  try {
    const markers: VerifiedBackupMarker[] = [];
    for (const [index, candidate] of candidates.entries()) {
      const markerTarget = join(stage, `marker-${index}`);
      const dataTarget = join(stage, `data-${index}`);
      command(binary, ['--no-cache', 'restore', `${candidate.id}:${candidate.path}`, '--target', markerTarget,
        '--verify'], resticEnv, 'Restic fixture retention marker verification');
      const marker = await readFixtureMarker(markerTarget);
      command(binary, ['--no-cache', 'restore', `${marker.snapshotId}:${marker.snapshotPath}`, '--target', dataTarget,
        '--verify'], resticEnv, 'Restic fixture retention data verification');
      const { manifest } = await readBackupManifest(dataTarget);
      if (manifest.format !== 2 || manifest.capturedAt !== marker.capturedAt) {
        throw new Error('Fixture retention marker does not match the backup manifest');
      }
      await verifyBackupFiles(dataTarget, manifest);
      markers.push({ markerSnapshotId: candidate.id, dataSnapshotId: marker.snapshotId,
        capturedAt: marker.capturedAt, verifiedAt: marker.verifiedAt, publishedAt: candidate.time });
      await rm(markerTarget, { recursive: true, force: true });
      await rm(dataTarget, { recursive: true, force: true });
    }
    return planExpiredBackupPairs(markers, ids, Date.now());
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function pruneDailyBackupRetentionFixture(
  root: string, binary: string, resticEnv: NodeJS.ProcessEnv, rejectDataRemovalForTest = false,
) {
  await assertDailyFixture(root, resticEnv, 'daily-last-success.json');
  return pruneVerifiedBackupRetention(root, binary, resticEnv, rejectDataRemovalForTest);
}

export async function pruneVerifiedBackupRetention(
  root: string, binary: string, resticEnv: NodeJS.ProcessEnv, rejectDataRemovalForTest = false,
) {
  const lockPath = join(root, 'daily-run.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  try {
    const plan = await planDailyBackupRetentionLocked(root, binary, resticEnv);
    if (plan.markerSnapshotIds.length) {
      command(binary, ['--no-cache', 'forget', ...plan.markerSnapshotIds], resticEnv,
        'Restic fixture retention marker removal');
    }
    if (plan.dataSnapshotIds.length) {
      const dataEnv = rejectDataRemovalForTest
        ? { ...resticEnv, RESTIC_PASSWORD: randomBytes(32).toString('hex') }
        : resticEnv;
      command(binary, ['--no-cache', 'forget', ...plan.dataSnapshotIds], dataEnv,
        'Restic fixture retention data removal');
    }
    if (plan.markerSnapshotIds.length || plan.dataSnapshotIds.length) {
      command(binary, ['--no-cache', 'prune'], resticEnv, 'Restic fixture retention prune');
      command(binary, ['--no-cache', 'check', '--read-data'], resticEnv, 'Restic fixture post-prune verification');
    }
    return plan;
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}
