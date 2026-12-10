import { lstat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { runDailyBackupFixture } from './daily-backup-fixture-core.mts';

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
await runDailyBackupFixture(root, binary, resticEnv, 'daily-last-success.json');
