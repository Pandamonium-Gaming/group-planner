import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  AbortMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectsCommand, ListMultipartUploadsCommand,
  ListObjectsV2Command, ListPartsCommand, S3Client, UploadPartCommand,
} from '@aws-sdk/client-s3';
import { runDailyBackupFixture } from './daily-backup-fixture-core.mts';

const rootValue = process.env.GP_DAILY_FIXTURE_ROOT;
const binary = process.env.GP_RESTIC_REHEARSAL_BINARY;
const account = process.env.GP_R2_TEST_ACCOUNT_ID;
const bucket = process.env.GP_R2_TEST_BUCKET;
const accessKeyId = process.env.GP_R2_TEST_ACCESS_KEY;
const secretAccessKey = process.env.GP_R2_TEST_SECRET_KEY;
const database = new URL(process.env.APP_DATABASE_URL ?? 'http://invalid');
const garage = new URL(process.env.S3_ENDPOINT ?? 'http://invalid');
if (process.env.GP_R2_REHEARSAL !== '1' || !rootValue || !binary
  || !account || !/^[a-f0-9]{32}$/.test(account)
  || !bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
  || !accessKeyId || !/^[a-f0-9]{32}$/.test(accessKeyId)
  || !secretAccessKey || !/^[a-f0-9]{64}$/.test(secretAccessKey)
  || !['postgres:', 'postgresql:'].includes(database.protocol)
  || !['localhost', '127.0.0.1'].includes(database.hostname)
  || database.pathname !== '/group_planner_rehearsal_validation' || database.search || database.hash
  || garage.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(garage.hostname)
  || garage.username || garage.password || garage.pathname !== '/' || garage.search || garage.hash
  || process.env.S3_REGION !== 'garage' || process.env.S3_BUCKET !== 'group-icons') {
  throw new Error('R2 rehearsal requires explicit test credentials and disposable local fixtures');
}
const root = resolve(rootValue);
const rootInfo = await lstat(root);
if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()
  || !/^group-planner-recovery-[a-f0-9]{32}$/.test(basename(root))
  || await realpath(dirname(root)) !== await realpath(tmpdir())) {
  throw new Error('R2 rehearsal requires a disposable recovery directory under the temporary directory');
}
const source = join(root, 'daily-recovered');
const sourceInfo = await lstat(source);
if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) {
  throw new Error('R2 rehearsal requires the recovered daily fixture');
}
const files = ['globals.sql', 'database.dump', 'icons.json', 'manifest.json'];
for (const name of files) {
  const info = await lstat(join(source, name));
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Invalid fixture file: ${name}`);
}
const localMarker = JSON.parse(await readFile(join(root, 'daily-last-success.json'), 'utf8')) as {
  snapshotId?: unknown; capturedAt?: unknown;
};
const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')) as { capturedAt?: unknown };
if (typeof localMarker.snapshotId !== 'string' || !/^[a-f0-9]{8,64}$/.test(localMarker.snapshotId)
  || typeof localMarker.capturedAt !== 'string' || localMarker.capturedAt !== manifest.capturedAt) {
  throw new Error('Recovered daily fixture does not match the local success marker');
}

const prefix = `gp-daily-rehearsal-${randomUUID()}/`;
const endpoint = `https://${account}.r2.cloudflarestorage.com`;
const client = new S3Client({ endpoint, region: 'auto', forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey } });
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(RESTIC_|AWS_|GP_R2_TEST_)/i.test(name)) delete env[name];
}
Object.assign(env, {
  RESTIC_REPOSITORY: `s3:${endpoint}/${bucket}/${prefix}`,
  RESTIC_PASSWORD: randomBytes(32).toString('hex'),
  AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_DEFAULT_REGION: 'auto',
});

function command(program: string, args: string[], variables: NodeJS.ProcessEnv, label: string) {
  const result = spawnSync(program, args, { env: variables, encoding: 'utf8', windowsHide: true,
    maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    let detail = result.stderr?.trim() || result.error?.message || `exit ${result.status}`;
    for (const secret of [secretAccessKey, accessKeyId, account, bucket]) {
      if (secret) detail = detail.split(secret).join('[redacted]');
    }
    throw new Error(`${label} failed: ${detail}`);
  }
  return result.stdout;
}

function expectWrongPasswordFailure(program: string, args: string[], variables: NodeJS.ProcessEnv, label: string) {
  const result = spawnSync(program, args, { env: variables, encoding: 'utf8', windowsHide: true,
    maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
  if (result.error) throw result.error;
  if (result.status === 0) throw new Error(`${label} unexpectedly succeeded`);
  if (!/wrong password|no key found/i.test(`${result.stdout}\n${result.stderr}`)) {
    throw new Error(`${label} failed without a Restic wrong-password error`);
  }
}

function snapshotIds(...filters: string[]) {
  if (!binary) throw new Error('R2 snapshot verification requires the Restic binary');
  const output = command(binary, ['--no-cache', 'snapshots', '--json', ...filters],
    env, 'R2 snapshot listing');
  const snapshots = JSON.parse(output) as unknown;
  if (!Array.isArray(snapshots)) throw new Error('R2 snapshot listing is invalid');
  const ids: string[] = [];
  for (const snapshot of snapshots) {
    if (typeof snapshot !== 'object' || snapshot === null || !('id' in snapshot)) {
      throw new Error('R2 snapshot listing is invalid');
    }
    const id = snapshot.id;
    if (typeof id !== 'string') throw new Error('R2 snapshot listing is invalid');
    ids.push(id);
  }
  return ids.sort();
}

function markerSnapshotIds() {
  return snapshotIds('--tag', 'gp-verified-marker');
}

function readiness(directory: string) {
  command(process.execPath, [resolve('scripts', 'check-backup-readiness.mts')], {
    ...env, BACKUP_DIRECTORY: directory, BACKUP_CAPACITY_PATH: root,
    BACKUP_MAX_AGE_SECONDS: '3600', BACKUP_MIN_FREE_BYTES: '1',
  }, 'Fixture integrity check');
}

async function hashFile(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function listKeys() {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: bucket, Prefix: prefix, ContinuationToken: token,
    }));
    for (const object of page.Contents ?? []) {
      if (!object.Key?.startsWith(prefix)) throw new Error('R2 returned an unexpected cleanup key');
      keys.push(object.Key);
    }
    if (page.IsTruncated && !page.NextContinuationToken) throw new Error('R2 prefix listing is incomplete');
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

async function listUploads() {
  const uploads: { Key: string; UploadId: string }[] = [];
  let keyMarker: string | undefined;
  let uploadMarker: string | undefined;
  do {
    const page = await client.send(new ListMultipartUploadsCommand({
      Bucket: bucket, Prefix: prefix, KeyMarker: keyMarker, UploadIdMarker: uploadMarker,
    }));
    for (const upload of page.Uploads ?? []) {
      if (!upload.Key?.startsWith(prefix) || !upload.UploadId) throw new Error('R2 returned an unexpected multipart upload');
      uploads.push({ Key: upload.Key, UploadId: upload.UploadId });
    }
    if (page.IsTruncated && (!page.NextKeyMarker || !page.NextUploadIdMarker)) {
      throw new Error('R2 multipart upload listing is incomplete');
    }
    keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
    uploadMarker = page.IsTruncated ? page.NextUploadIdMarker : undefined;
  } while (keyMarker);
  return uploads;
}

let ownsPrefix = false;
let stage: string | undefined;
let failure: unknown;
let cleanupFailed = false;
let syntheticUploadId: string | undefined;
try {
  if ((await listKeys()).length || (await listUploads()).length) {
    throw new Error('Generated R2 test prefix is not empty');
  }
  stage = await mkdtemp(join(root, 'r2-verify-'));
  readiness(source);
  ownsPrefix = true;
  command(binary, ['--no-cache', 'init'], env, 'R2 repository initialization');
  const output = command(binary, ['--no-cache', 'backup', '--json', '--tag', 'gp-recovery-anchor', source],
    env, 'R2 fixture backup');
  const summaries = output.trim().split(/\r?\n/).map(line => JSON.parse(line) as {
    message_type?: string; snapshot_id?: string;
  }).filter(line => line.message_type === 'summary');
  const snapshotId = summaries[0]?.snapshot_id;
  if (summaries.length !== 1 || typeof snapshotId !== 'string' || !/^[a-f0-9]{8,64}$/.test(snapshotId)) {
    throw new Error('R2 fixture backup did not report a snapshot ID');
  }
  command(binary, ['--no-cache', 'check', '--read-data'], env, 'R2 repository verification');
  const snapshotPath = process.platform === 'win32' ? `/${source.replace(':', '').replaceAll('\\', '/')}` : source;
  command(binary, ['--no-cache', 'restore', `${snapshotId}:${snapshotPath}`, '--target', stage, '--verify'],
    env, 'R2 verification restore');
  readiness(stage);
  for (const name of files) {
    if (await hashFile(join(source, name)) !== await hashFile(join(stage, name))) {
      throw new Error(`R2 restored fixture differs: ${name}`);
    }
  }
  const markerDirectory = join(root, 'r2-marker-publish');
  await mkdir(markerDirectory);
  const markerPath = join(markerDirectory, 'verified.json');
  await writeFile(markerPath, JSON.stringify({
    format: 1, snapshotId, snapshotPath, capturedAt: localMarker.capturedAt, verifiedAt: new Date().toISOString(),
  }), { flag: 'wx', mode: 0o600 });
  command(binary, ['--no-cache', 'backup', '--tag', 'gp-verified-marker,gp-recovery-anchor', markerDirectory],
    env, 'R2 verified-marker publication');
  const expectedMarker = await readFile(markerPath, 'utf8');
  const priorMarkerSnapshots = markerSnapshotIds();
  if (priorMarkerSnapshots.length !== 1) throw new Error('R2 repository does not have exactly one initial marker snapshot');
  await rm(markerDirectory, { recursive: true, force: false });

  const loadDirectory = join(root, 'r2-synthetic-load');
  await mkdir(loadDirectory);
  const loadFile = join(loadDirectory, 'random.bin');
  const outputFile = await open(loadFile, 'wx', 0o600);
  try {
    for (let i = 0; i < 64; i++) await outputFile.writeFile(randomBytes(1024 * 1024));
  } finally {
    await outputFile.close();
  }
  if ((await lstat(loadFile)).size !== 64 * 1024 * 1024) {
    throw new Error('R2 synthetic load does not have the expected size');
  }
  const loadStart = performance.now();
  const loadOutput = command(binary, ['--no-cache', 'backup', '--json', loadDirectory], env, 'R2 synthetic load backup');
  const loadBackupSeconds = (performance.now() - loadStart) / 1000;
  const loadSummaries = loadOutput.trim().split(/\r?\n/).map(line => JSON.parse(line) as {
    message_type?: string; snapshot_id?: string;
  }).filter(line => line.message_type === 'summary');
  const loadSnapshot = loadSummaries[0]?.snapshot_id;
  if (loadSummaries.length !== 1 || typeof loadSnapshot !== 'string' || !/^[a-f0-9]{8,64}$/.test(loadSnapshot)) {
    throw new Error('R2 synthetic load backup did not report a snapshot ID');
  }
  const checkStart = performance.now();
  command(binary, ['--no-cache', 'check', '--read-data'], env, 'R2 synthetic load repository verification');
  const loadCheckSeconds = (performance.now() - checkStart) / 1000;
  const loadSnapshotPath = process.platform === 'win32'
    ? `/${loadDirectory.replace(':', '').replaceAll('\\', '/')}` : loadDirectory;
  const loadRestore = join(root, 'r2-load-restored');
  const loadRestoreStart = performance.now();
  command(binary, ['--no-cache', 'restore', `${loadSnapshot}:${loadSnapshotPath}`,
    '--target', loadRestore, '--verify'], env, 'R2 synthetic load restore');
  const loadRestoreSeconds = (performance.now() - loadRestoreStart) / 1000;
  if (await hashFile(loadFile) !== await hashFile(join(loadRestore, 'random.bin'))) {
    throw new Error('R2 restored synthetic load differs');
  }
  console.log(`R2 64 MiB incompressible fixture: backup ${loadBackupSeconds.toFixed(1)}s, `
    + `full-data check ${loadCheckSeconds.toFixed(1)}s, restore ${loadRestoreSeconds.toFixed(1)}s.`);

  const markerSnapshotPath = process.platform === 'win32'
    ? `/${markerDirectory.replace(':', '').replaceAll('\\', '/')}` : markerDirectory;
  const failedMarkerDirectory = join(root, 'r2-marker-failure');
  await mkdir(failedMarkerDirectory);
  await writeFile(join(failedMarkerDirectory, 'verified.json'), JSON.stringify({
    format: 1, snapshotId: loadSnapshot, snapshotPath: loadSnapshotPath,
    capturedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(),
  }), { flag: 'wx', mode: 0o600 });
  const wrongPassword = randomBytes(32).toString('hex');
  expectWrongPasswordFailure(binary, ['--no-cache', 'backup', '--tag', 'gp-verified-marker', failedMarkerDirectory],
    { ...env, RESTIC_PASSWORD: wrongPassword }, 'R2 wrong-password marker publication');
  if (JSON.stringify(markerSnapshotIds()) !== JSON.stringify(priorMarkerSnapshots)) {
    throw new Error('Denied R2 marker publication changed the tagged marker snapshots');
  }
  const deniedMarkerRestore = join(root, 'r2-marker-after-denial');
  command(binary, ['--no-cache', 'restore', '--tag', 'gp-verified-marker', `latest:${markerSnapshotPath}`,
    '--target', deniedMarkerRestore, '--verify'], env, 'R2 prior marker recovery after denied publication');
  if (await readFile(join(deniedMarkerRestore, 'verified.json'), 'utf8') !== expectedMarker) {
    throw new Error('Denied R2 marker publication changed the previously verified marker');
  }
  await rm(failedMarkerDirectory, { recursive: true, force: false });

  command(binary, ['--no-cache', 'forget', '--keep-last', '1', '--keep-tag', 'gp-recovery-anchor',
    '--group-by', '', '--prune'], env, 'R2 synthetic retention and prune');
  const retainedSnapshots = snapshotIds();
  if (retainedSnapshots.length !== 3 || !retainedSnapshots.includes(snapshotId)
    || !retainedSnapshots.includes(loadSnapshot) || !retainedSnapshots.includes(priorMarkerSnapshots[0])) {
    throw new Error('R2 retention did not preserve the newest data, anchored data and marker snapshots');
  }
  if (JSON.stringify(markerSnapshotIds()) !== JSON.stringify(priorMarkerSnapshots)) {
    throw new Error('R2 retention removed or changed the recovery marker snapshot');
  }
  command(binary, ['--no-cache', 'check', '--read-data'], env, 'R2 post-prune repository verification');
  const retainedRestore = join(root, 'r2-retained-data-restored');
  command(binary, ['--no-cache', 'restore', `${snapshotId}:${snapshotPath}`, '--target', retainedRestore, '--verify'],
    env, 'R2 recovery-anchor restore after pruning');
  for (const name of files) {
    if (await hashFile(join(source, name)) !== await hashFile(join(retainedRestore, name))) {
      throw new Error(`R2 retained recovery anchor differs: ${name}`);
    }
  }
  console.log('R2 retention/prune preserved and restored the tagged data anchor and marker.');

  const markerRestore = join(root, 'r2-marker-restored');
  command(binary, ['--no-cache', 'restore', '--tag', 'gp-verified-marker', `latest:${markerSnapshotPath}`,
    '--target', markerRestore, '--verify'], env, 'R2 verified-marker recovery');
  const marker = JSON.parse(await readFile(join(markerRestore, 'verified.json'), 'utf8')) as {
    format?: unknown; snapshotId?: unknown; snapshotPath?: unknown; capturedAt?: unknown;
  };
  if (marker.format !== 1 || marker.snapshotId !== snapshotId || marker.snapshotPath !== snapshotPath
    || marker.capturedAt !== localMarker.capturedAt) {
    throw new Error('Recovered R2 verified marker differs');
  }
  const recovered = join(root, 'r2-recovered');
  command(binary, ['--no-cache', 'restore', `${marker.snapshotId}:${marker.snapshotPath}`,
    '--target', recovered, '--verify'], env, 'R2 marked snapshot recovery');
  readiness(recovered);
  for (const name of files) {
    if (await hashFile(join(source, name)) !== await hashFile(join(recovered, name))) {
      throw new Error(`R2 recovered fixture differs: ${name}`);
    }
  }

  const retentionNow = Date.now();
  const retentionSnapshots: { age: number; id: string; path: string; data: string }[] = [];
  for (const age of [31, 29, 0]) {
    const directory = join(root, `r2-retention-${age}`);
    await mkdir(directory);
    const data = `synthetic recovery data ${age}`;
    await writeFile(join(directory, 'data.txt'), data, { flag: 'wx', mode: 0o600 });
    await writeFile(join(directory, 'verified.json'), JSON.stringify({ dataSha256: createHash('sha256').update(data).digest('hex') }),
      { flag: 'wx', mode: 0o600 });
    const time = new Date(retentionNow - age * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    const result = command(binary, ['--no-cache', 'backup', '--json', '--tag', 'gp-retention-window',
      '--time', time, directory], { ...env, TZ: 'UTC' }, 'R2 dated retention fixture backup');
    const summaries = result.trim().split(/\r?\n/).map(line => JSON.parse(line) as {
      message_type?: string; snapshot_id?: string;
    }).filter(line => line.message_type === 'summary');
    const id = summaries[0]?.snapshot_id;
    if (summaries.length !== 1 || typeof id !== 'string' || !/^[a-f0-9]{8,64}$/.test(id)) {
      throw new Error('Dated retention fixture did not report a snapshot ID');
    }
    const path = process.platform === 'win32' ? `/${directory.replace(':', '').replaceAll('\\', '/')}` : directory;
    retentionSnapshots.push({ age, id, path, data });
  }
  command(binary, ['--no-cache', 'forget', '--tag', 'gp-retention-window', '--keep-within', '30d',
    '--group-by', '', '--prune'], env, 'R2 30-day synthetic retention and prune');
  const retainedDated = snapshotIds('--tag', 'gp-retention-window');
  const expectedDated = retentionSnapshots.filter(snapshot => snapshot.age !== 31);
  if (retainedDated.length !== 2 || expectedDated.some(snapshot => !retainedDated.some(id => id.startsWith(snapshot.id)))
    || retainedDated.some(id => id.startsWith(retentionSnapshots[0].id))) {
    throw new Error('R2 30-day retention did not remove the 31-day fixture and preserve the 29-day and newest fixtures');
  }
  command(binary, ['--no-cache', 'check', '--read-data'], env, 'R2 30-day post-prune verification');
  const oldestRetained = expectedDated[0];
  const windowRestore = join(root, 'r2-retention-window-restored');
  command(binary, ['--no-cache', 'restore', `${oldestRetained.id}:${oldestRetained.path}`, '--target', windowRestore,
    '--verify'], env, 'R2 29-day fixture restore');
  const data = await readFile(join(windowRestore, 'data.txt'), 'utf8');
  const verification = JSON.parse(await readFile(join(windowRestore, 'verified.json'), 'utf8')) as { dataSha256?: unknown };
  if (data !== oldestRetained.data || verification.dataSha256 !== createHash('sha256').update(data).digest('hex')) {
    throw new Error('R2 29-day retained fixture data and marker differ');
  }
  console.log('R2 30-day synthetic window pruned the 31-day fixture and restored the 29-day fixture and marker.');

  await runDailyBackupFixture(root, binary, env, 'r2-daily-last-success.json');
  const dailyMarkerPath = join(root, 'r2-daily-last-success.json');
  const dailyMarkerBytes = await readFile(dailyMarkerPath);
  const dailyMarker = JSON.parse(dailyMarkerBytes.toString('utf8')) as {
    snapshotId: string; snapshotPath: string;
  };
  let denied = false;
  try {
    await runDailyBackupFixture(root, binary, { ...env, RESTIC_PASSWORD: randomBytes(32).toString('hex') },
      'r2-daily-last-success.json');
  } catch (error) {
    if (!(error instanceof Error) || !/Restic fixture upload failed \(exit \d+; wrong password or no key found\)/.test(error.message)) throw error;
    denied = true;
  }
  if (!denied || !dailyMarkerBytes.equals(await readFile(dailyMarkerPath))) {
    throw new Error('Failed R2 daily fixture upload changed the verified marker');
  }
  const dailyMarkerDirectory = join(root, 'r2-daily-marker-publish');
  await mkdir(dailyMarkerDirectory);
  await writeFile(join(dailyMarkerDirectory, 'verified.json'), dailyMarkerBytes, { flag: 'wx', mode: 0o600 });
  command(binary, ['--no-cache', 'backup', '--tag', 'gp-daily-runner-marker', dailyMarkerDirectory],
    env, 'R2 daily fixture marker publication');
  const dailyMarkerSnapshotPath = process.platform === 'win32'
    ? `/${dailyMarkerDirectory.replace(':', '').replaceAll('\\', '/')}` : dailyMarkerDirectory;
  const dailyMarkerRestore = join(root, 'r2-daily-marker-restored');
  command(binary, ['--no-cache', 'restore', '--tag', 'gp-daily-runner-marker',
    `latest:${dailyMarkerSnapshotPath}`, '--target', dailyMarkerRestore, '--verify'],
  env, 'R2 daily fixture marker recovery');
  if (!dailyMarkerBytes.equals(await readFile(join(dailyMarkerRestore, 'verified.json')))) {
    throw new Error('R2 daily fixture recovered marker differs');
  }
  const dailyRecovered = join(root, 'r2-daily-recovered');
  command(binary, ['--no-cache', 'restore', `${dailyMarker.snapshotId}:${dailyMarker.snapshotPath}`,
    '--target', dailyRecovered, '--verify'], env, 'R2 daily fixture exact-snapshot recovery');
  readiness(dailyRecovered);
  console.log('Direct R2 daily fixture backup, rejected upload and marker recovery passed.');

  const multipart = await client.send(new CreateMultipartUploadCommand({
    Bucket: bucket, Key: `${prefix}synthetic-incomplete-upload`,
  }));
  syntheticUploadId = multipart.UploadId;
  if (!syntheticUploadId) throw new Error('R2 did not report the synthetic multipart upload ID');
  await client.send(new UploadPartCommand({
    Bucket: bucket, Key: `${prefix}synthetic-incomplete-upload`, UploadId: syntheticUploadId,
    PartNumber: 1, Body: Buffer.from('synthetic'),
  }));
  // R2 returned different opaque IDs for the same upload in create and list responses.
  if (!(await listUploads()).some(upload => upload.Key === `${prefix}synthetic-incomplete-upload`)) {
    throw new Error('R2 did not list the synthetic multipart upload');
  }
  console.log('R2 fixture backup, retention/prune, full-data check and off-site marked exact-snapshot recovery passed.');
} catch (error) {
  failure = error;
} finally {
  if (ownsPrefix) {
    try {
      for (const upload of await listUploads()) {
        await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, ...upload }));
      }
      if (syntheticUploadId) {
        try {
          await client.send(new ListPartsCommand({
            Bucket: bucket, Key: `${prefix}synthetic-incomplete-upload`, UploadId: syntheticUploadId,
          }));
          throw new Error('Synthetic multipart upload remains after cleanup');
        } catch (error) {
          if (!(error instanceof Error && error.name === 'NoSuchUpload')) throw error;
        }
      }
      const keys = await listKeys();
      for (let i = 0; i < keys.length; i += 1000) {
        const result = await client.send(new DeleteObjectsCommand({
          Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map(Key => ({ Key })) },
        }));
        if (result.Errors?.length) throw new Error('R2 refused one or more object deletions');
      }
      if ((await listKeys()).length || (await listUploads()).length) {
        throw new Error('R2 test prefix is not empty after cleanup');
      }
      console.log('R2 test prefix cleanup passed; object and multipart listings are empty.');
    } catch (error) {
      console.error(`R2 cleanup failed for generated prefix ${prefix}.`);
      if (error instanceof Error && '$metadata' in error) {
        console.error(`R2 cleanup request failed (${error.name}).`);
      } else {
        console.error('R2 cleanup could not be verified.');
      }
      cleanupFailed = true;
    }
  }
  if (stage) {
    try { await rm(stage, { recursive: true, force: true }); }
    catch { cleanupFailed = true; console.error(`Local verification cleanup failed: ${stage}`); }
  }
  client.destroy();
}
if (failure) {
  if (failure instanceof Error && '$metadata' in failure) {
    console.error(`R2 request failed (${failure.name}); inspect test credentials and bucket permissions.`);
  } else {
    console.error(failure instanceof Error ? failure.message : 'R2 rehearsal failed.');
  }
}
if (failure || cleanupFailed) process.exitCode = 1;
