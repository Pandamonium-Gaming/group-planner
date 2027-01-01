import { open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { restoreBackupDatabase } from './restore-backup-database.mts';
import { privateBackupRoot } from './verified-backup.mts';

if (process.argv.length !== 2 || process.env.GP_RECOVERY_CONFIRM_ISOLATED !== '1') {
  throw new Error('Database recovery requires an explicitly confirmed isolated destination');
}
const adminUrl = process.env.RECOVERY_ADMIN_URL;
const rootValue = process.env.GP_BACKUP_STATE_DIR;
if (!adminUrl || !rootValue) throw new Error('Recovery administrator and state directory are required');
const root = await privateBackupRoot(rootValue);
process.umask(0o077);
const lockPath = join(root, 'daily-run.lock');
const lock = await open(lockPath, 'wx', 0o600);
try {
  await restoreBackupDatabase(join(root, 'daily-recovered'), adminUrl,
    process.env.RECOVERY_SOURCE_BOOTSTRAP_ROLE, process.env.GP_RECOVERY_RESTORE_METADATA === '1');
  console.log('Restored database and global roles to the isolated recovery cluster.');
} finally {
  await lock.close();
  await unlink(lockPath);
}
