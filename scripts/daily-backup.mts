import { isAbsolute } from 'node:path';
import { planVerifiedBackupRetention, pruneVerifiedBackupRetention, recoverVerifiedBackup } from './daily-backup-fixture-core.mts';
import { privateBackupRoot, runLocalVerifiedBackup } from './verified-backup.mts';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const action = process.argv[2] ?? 'backup';
if (process.argv.length > 3 || !['backup', 'recover', 'plan-retention', 'prune-retention'].includes(action)) {
  throw new Error('Usage: daily-backup.mts [backup|recover|plan-retention|prune-retention]');
}
if (action === 'prune-retention' && process.env.GP_BACKUP_MAINTENANCE_CONFIRMED !== '1') {
  throw new Error('Retention pruning requires an exclusive maintenance window confirmation');
}
const rootValue = required('GP_BACKUP_STATE_DIR');
const binary = required('GP_BACKUP_RESTIC_BINARY');
const repositoryValue = required('GP_BACKUP_REPOSITORY');
const password = required('GP_BACKUP_RESTIC_PASSWORD');
const accessKey = required('GP_BACKUP_R2_ACCESS_KEY');
const secretKey = required('GP_BACKUP_R2_SECRET_KEY');
if (!isAbsolute(rootValue) || !isAbsolute(binary) || !repositoryValue.startsWith('s3:https://')) {
  throw new Error('Invalid backup configuration');
}
let repository: URL;
try {
  repository = new URL(repositoryValue.slice(3));
} catch {
  throw new Error('Invalid backup repository configuration');
}
if (repository.protocol !== 'https:' || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(repository.hostname)
  || repository.port || repository.username || repository.password || repository.search || repository.hash
  || !/^\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\/[a-zA-Z0-9][a-zA-Z0-9/_-]*$/.test(repository.pathname)) {
  throw new Error('Backup requires a dedicated R2 repository prefix');
}
let source: { databaseUrl: string; storageEndpoint: string; storageAccessKey: string;
  storageSecretKey: string; minFreeBytes: string } | undefined;
if (action === 'backup') {
  const databaseUrl = required('APP_DATABASE_URL');
  const endpointValue = required('S3_ENDPOINT');
  const storageAccessKey = required('S3_ACCESS_KEY');
  const storageSecretKey = required('S3_SECRET_KEY');
  const minFreeBytes = required('GP_BACKUP_MIN_FREE_BYTES');
  let endpoint: URL;
  try {
    endpoint = new URL(endpointValue);
  } catch {
    throw new Error('Invalid backup source endpoint');
  }
  if (!/^[1-9]\d*$/.test(minFreeBytes) || endpoint.protocol !== 'http:'
    || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
    || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
    || process.env.S3_BUCKET !== 'group-icons' || process.env.S3_REGION !== 'garage') {
    throw new Error('Backup requires a local Garage bucket and a positive free-space threshold');
  }
  source = { databaseUrl, storageEndpoint: endpoint.href, storageAccessKey, storageSecretKey, minFreeBytes };
}
const root = await privateBackupRoot(rootValue);
process.umask(0o077);
const resticEnv = { ...process.env };
for (const name of Object.keys(resticEnv)) {
  if (/^(RESTIC_|AWS_|S3_|GP_BACKUP_)/i.test(name)
    || ['APP_DATABASE_URL', 'AUTH_DATABASE_URL', 'DATABASE_URL'].includes(name)) delete resticEnv[name];
}
Object.assign(resticEnv, {
  RESTIC_REPOSITORY: repositoryValue, RESTIC_PASSWORD: password,
  AWS_ACCESS_KEY_ID: accessKey, AWS_SECRET_ACCESS_KEY: secretKey, AWS_DEFAULT_REGION: 'auto',
});
if (action === 'recover') {
  await recoverVerifiedBackup(root, binary, resticEnv);
} else if (action === 'plan-retention') {
  console.log(JSON.stringify(await planVerifiedBackupRetention(root, binary, resticEnv)));
} else if (action === 'prune-retention') {
  console.log(JSON.stringify(await pruneVerifiedBackupRetention(root, binary, resticEnv)));
} else {
  if (!source) throw new Error('Backup source configuration is required');
  const success = await runLocalVerifiedBackup({
    root, binary, resticEnv, markerName: 'daily-last-success.json', ...source,
  });
  console.log(`Verified daily backup: snapshot ${success.snapshotId}.`);
}
