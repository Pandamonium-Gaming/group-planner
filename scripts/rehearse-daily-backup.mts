import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, open, readFile, realpath, rename, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const rootValue = process.env.GP_DAILY_FIXTURE_ROOT;
const binary = process.env.GP_RESTIC_REHEARSAL_BINARY;
const repositoryValue = process.env.GP_DAILY_FIXTURE_REPOSITORY;
const password = process.env.GP_DAILY_FIXTURE_PASSWORD;
const backupAccessKey = process.env.GP_DAILY_FIXTURE_ACCESS_KEY;
const backupSecretKey = process.env.GP_DAILY_FIXTURE_SECRET_KEY;
const databaseValue = process.env.APP_DATABASE_URL;
const endpointValue = process.env.S3_ENDPOINT;
if (!rootValue || !binary || !repositoryValue?.startsWith('s3:') || !password
  || !backupAccessKey || !backupSecretKey || !databaseValue || !endpointValue
  || !process.env.S3_ACCESS_KEY || !process.env.S3_SECRET_KEY) {
  throw new Error('Disposable daily backup fixture settings are required');
}
const database = new URL(databaseValue);
const endpoint = new URL(endpointValue);
const repository = new URL(repositoryValue.slice(3));
if (!['postgres:', 'postgresql:'].includes(database.protocol)
  || !['localhost', '127.0.0.1'].includes(database.hostname)
  || database.pathname !== '/group_planner_rehearsal_validation' || database.search || database.hash
  || endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
  || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
  || process.env.S3_REGION !== 'garage' || process.env.S3_BUCKET !== 'group-icons'
  || repository.origin !== endpoint.origin || repository.username || repository.password
  || repository.search || repository.hash
  || !/^\/backup-fixtures\/daily-[a-f0-9]{32}$/.test(repository.pathname)) {
  throw new Error('Daily backup requires the disposable loopback database and Garage fixture repository');
}
const root = resolve(rootValue);
const rootInfo = await lstat(root);
if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()
  || !/^group-planner-recovery-[a-f0-9]{32}$/.test(basename(root))
  || await realpath(dirname(root)) !== await realpath(tmpdir())) {
  throw new Error('Daily backup root must be a disposable recovery directory under the temporary directory');
}

const resticEnv = { ...process.env };
for (const name of Object.keys(resticEnv)) {
  if (/^(RESTIC_|AWS_)/i.test(name)) delete resticEnv[name];
}
Object.assign(resticEnv, {
  RESTIC_REPOSITORY: repositoryValue, RESTIC_PASSWORD: password,
  AWS_ACCESS_KEY_ID: backupAccessKey, AWS_SECRET_ACCESS_KEY: backupSecretKey, AWS_DEFAULT_REGION: 'garage',
});

function command(program: string, args: string[], env: NodeJS.ProcessEnv, label: string) {
  const result = spawnSync(program, args, { env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${label} failed`, { cause: result.error });
  if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status}): ${result.stderr.trim()}`);
  return result.stdout;
}

function readiness(directory: string) {
  command(process.execPath, [resolve('scripts', 'check-backup-readiness.mts')], {
    ...process.env, BACKUP_DIRECTORY: directory, BACKUP_CAPACITY_PATH: root,
    BACKUP_MAX_AGE_SECONDS: '3600', BACKUP_MIN_FREE_BYTES: '1',
  }, 'Fixture backup integrity check');
}

async function hashFile(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

const lockPath = join(root, 'daily-run.lock');
const lock = await open(lockPath, 'wx', 0o600);
try {
  const successPath = join(root, 'daily-last-success.json');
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
    command(process.execPath, ['--import', 'tsx', resolve('scripts', 'rehearse-online-garage-fixture.mts'), 'export'], {
      ...process.env, GP_ONLINE_BACKUP_DIRECTORY: source,
    }, 'Disposable PostgreSQL and icon export');
    readiness(source);
    const output = command(binary, ['--no-cache', 'backup', '--json', source], resticEnv, 'Restic fixture upload');
    const summaries = output.trim().split(/\r?\n/).map(line => JSON.parse(line) as {
      message_type?: string; snapshot_id?: string;
    }).filter(line => line.message_type === 'summary');
    const snapshotId = summaries[0]?.snapshot_id;
    if (summaries.length !== 1 || typeof snapshotId !== 'string' || !/^[a-f0-9]{8,64}$/.test(snapshotId)) {
      throw new Error('Restic fixture upload did not report a snapshot ID');
    }
    command(binary, ['--no-cache', 'check', '--read-data'], resticEnv, 'Restic fixture repository verification');
    const snapshotPath = process.platform === 'win32'
      ? `/${source.replace(':', '').replaceAll('\\', '/')}`
      : source;
    command(binary, ['--no-cache', 'restore', `${snapshotId}:${snapshotPath}`, '--target', restored, '--verify'],
      resticEnv, 'Restic fixture restore verification');
    readiness(restored);
    for (const name of ['globals.sql', 'database.dump', 'icons.json', 'manifest.json']) {
      if (await hashFile(join(source, name)) !== await hashFile(join(restored, name))) {
        throw new Error(`Restic restored fixture differs: ${name}`);
      }
    }
    const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')) as {
      capturedAt?: unknown; completedAt?: unknown;
    };
    if (typeof manifest.capturedAt !== 'string' || typeof manifest.completedAt !== 'string'
      || !Number.isFinite(Date.parse(manifest.capturedAt)) || !Number.isFinite(Date.parse(manifest.completedAt))
      || Date.parse(manifest.capturedAt) > Date.parse(manifest.completedAt)) {
      throw new Error('Fixture backup snapshot time is invalid');
    }
    success = { format: 1, snapshotId, snapshotPath, capturedAt: manifest.capturedAt, verifiedAt: new Date().toISOString() };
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
  console.log(`Disposable daily backup verified: snapshot ${success.snapshotId}.`);
} finally {
  await lock.close();
  await unlink(lockPath);
}
