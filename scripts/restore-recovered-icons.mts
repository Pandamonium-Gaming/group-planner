import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { restoreBackupIcons } from './restore-backup-icons.mts';
import { privateBackupRoot } from './verified-backup.mts';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

if (process.argv.length !== 2 || process.env.GP_RECOVERY_CONFIRM_ISOLATED !== '1') {
  throw new Error('Icon recovery requires an explicitly confirmed isolated destination');
}
const databaseUrl = required('RECOVERY_DATABASE_URL');
const endpointValue = required('RECOVERY_S3_ENDPOINT');
const accessKeyId = required('RECOVERY_S3_ACCESS_KEY');
const secretAccessKey = required('RECOVERY_S3_SECRET_KEY');
let database: URL;
let endpoint: URL;
try {
  database = new URL(databaseUrl);
  endpoint = new URL(endpointValue);
} catch {
  throw new Error('Invalid recovery destination configuration');
}
if (!['postgres:', 'postgresql:'].includes(database.protocol)
  || !['localhost', '127.0.0.1'].includes(database.hostname)
  || !database.username || !database.password || database.pathname !== '/group_planner_recovery'
  || database.search || database.hash || endpoint.protocol !== 'http:'
  || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
  || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
  throw new Error('Icon recovery requires a local recovery database and local Garage endpoint');
}
const root = await privateBackupRoot(required('GP_BACKUP_STATE_DIR'));
process.umask(0o077);
const storage = new S3Client({
  endpoint: endpoint.href, region: 'garage', forcePathStyle: true, credentials: { accessKeyId, secretAccessKey },
});
try {
  const lockPath = join(root, 'daily-run.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  try {
    const count = await restoreBackupIcons({
      directory: join(root, 'daily-recovered'), storage,
      destination: { databaseUrl, endpoint, bucket: 'group-icons', region: 'garage', remote: false },
    });
    console.log(`Restored and verified ${count} icons in the isolated recovery bucket.`);
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
} finally {
  storage.destroy();
}
