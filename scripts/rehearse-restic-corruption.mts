import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const endpointValue = process.env.S3_ENDPOINT;
const repository = process.env.RESTIC_REPOSITORY;
const binary = process.env.GP_RESTIC_REHEARSAL_BINARY;
const accessKeyId = process.env.S3_ACCESS_KEY;
const secretAccessKey = process.env.S3_SECRET_KEY;
if (!endpointValue || !repository?.startsWith('s3:') || !binary || !accessKeyId || !secretAccessKey) {
  throw new Error('Disposable Restic corruption fixture settings are required');
}
const endpoint = new URL(endpointValue);
const repositoryUrl = new URL(repository.slice(3));
const daily = process.argv[2] === 'daily';
const expectedPath = daily ? /^\/backup-fixtures\/daily-[a-f0-9]{32}$/ : /^\/backup-fixtures\/restic-[a-f0-9]{32}-history$/;
if (endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
  || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
  || process.env.S3_REGION !== 'garage' || repositoryUrl.origin !== endpoint.origin
  || repositoryUrl.username || repositoryUrl.password || repositoryUrl.search || repositoryUrl.hash
  || !expectedPath.test(repositoryUrl.pathname) || (daily && process.env.GP_DAILY_FIXTURE_REPOSITORY !== repository)) {
  throw new Error('Restic corruption rehearsal requires its unique loopback fixture repository');
}
let marker: string | undefined;
if (daily) {
  if (!process.env.GP_DAILY_FIXTURE_ROOT) throw new Error('Daily corruption fixture root is required');
  const root = resolve(process.env.GP_DAILY_FIXTURE_ROOT);
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink() || !/^group-planner-recovery-[a-f0-9]{32}$/.test(basename(root))
    || await realpath(dirname(root)) !== await realpath(tmpdir())) {
    throw new Error('Daily corruption fixture root must be a disposable recovery directory');
  }
  marker = join(root, 'daily-last-success.json');
}
const bucket = 'backup-fixtures';
const prefix = `${repositoryUrl.pathname.slice(`/${bucket}/`.length)}/data/`;
const client = new S3Client({
  endpoint: endpoint.href, region: 'garage', forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
});
const check = () => {
  const result = spawnSync(binary, ['--no-cache', 'check', '--read-data'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
};
try {
  const before = check();
  if (before.status !== 0) throw new Error(`Restic history repository was unhealthy before corruption: ${before.stderr}`);
  const objects = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
  const pack = objects.Contents?.find((object) => object.Key && /\/[a-f0-9]{64}$/.test(object.Key));
  if (!pack?.Key || !pack.Size || pack.Size > 4 * 1024 * 1024) {
    throw new Error('Restic history fixture pack is missing or unexpectedly large');
  }
  const stored = await client.send(new GetObjectCommand({ Bucket: bucket, Key: pack.Key }));
  if (!stored.Body) throw new Error('Restic history fixture pack has no body');
  const original = Buffer.from(await stored.Body.transformToByteArray());
  assert.equal(original.length, pack.Size);
  const altered = Buffer.from(original);
  altered[Math.floor(altered.length / 2)] ^= 1;
  try {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: pack.Key, Body: altered }));
    const damaged = check();
    assert.notEqual(damaged.status, 0, 'Restic accepted an altered data pack');
    assert.ok(`${damaged.stdout}\n${damaged.stderr}`.includes(pack.Key.slice(-64)),
      'Restic failure did not identify the altered pack');
    if (marker) {
      const previous = await readFile(marker);
      const backup = spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts', 'rehearse-daily-backup.mts')], {
        encoding: 'utf8', windowsHide: true,
      });
      if (backup.error) throw backup.error;
      assert.notEqual(backup.status, 0, 'Daily fixture reported success with a corrupted repository');
      assert.match(backup.stderr, /Restic fixture repository verification failed/);
      assert.deepEqual(await readFile(marker), previous, 'Failed verification changed the last-success marker');
    }
  } finally {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: pack.Key, Body: original }));
  }
  const repaired = check();
  if (repaired.status !== 0) throw new Error(`Restic history repository was unhealthy after repair: ${repaired.stderr}`);
  console.log('Restic rejected an altered fixture pack and passed again after the original bytes were restored.');
} finally {
  client.destroy();
}
