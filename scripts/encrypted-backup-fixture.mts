import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const names = ['globals.sql', 'database.dump', 'icons.json', 'manifest.json'] as const;
const header = Buffer.from('group-planner-synthetic-backup-v1\n');
const maxBytes = 64 * 1024 * 1024;
type Archive = { format: 1; files: Record<string, string> };

function checkKey(key: Buffer) {
  if (key.length !== 32) throw new Error('Fixture encryption key must be 32 bytes');
}

export async function encryptFixtureBackup(directory: string, key: Buffer): Promise<Buffer> {
  checkKey(key);
  const check = spawnSync(process.execPath, ['scripts/check-backup-readiness.mts'], {
    env: { ...process.env, BACKUP_DIRECTORY: directory, BACKUP_CAPACITY_PATH: directory,
      BACKUP_MAX_AGE_SECONDS: '3600', BACKUP_MIN_FREE_BYTES: '1' },
    encoding: 'utf8', windowsHide: true,
  });
  if (check.error || check.status !== 0) throw new Error('Fixture backup integrity check failed');
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')) as { format: number };
  if (manifest.format !== 2) throw new Error('Expected an online fixture backup');
  const files: Record<string, string> = {};
  let total = 0;
  for (const name of names) {
    const info = await lstat(join(directory, name));
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Fixture backup contains an invalid file');
    total += info.size;
    if (total > maxBytes) throw new Error('Fixture backup exceeds the in-memory rehearsal limit');
    files[name] = (await readFile(join(directory, name))).toString('base64');
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(header);
  const plaintext = Buffer.from(JSON.stringify({ format: 1, files } satisfies Archive));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([header, nonce, cipher.getAuthTag(), encrypted]);
}

export function decryptFixtureBackup(bundle: Buffer, key: Buffer): Record<string, Buffer> {
  checkKey(key);
  if (bundle.length < header.length + 28 || bundle.length > maxBytes * 2
    || !bundle.subarray(0, header.length).equals(header)) {
    throw new Error('Invalid encrypted fixture backup');
  }
  const nonce = bundle.subarray(header.length, header.length + 12);
  const tag = bundle.subarray(header.length + 12, header.length + 28);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(bundle.subarray(header.length + 28)), decipher.final()]);
  const archive = JSON.parse(plaintext.toString('utf8')) as Partial<Archive>;
  if (archive.format !== 1 || !archive.files || typeof archive.files !== 'object'
    || Array.isArray(archive.files) || Object.keys(archive.files).sort().join(',') !== [...names].sort().join(',')) {
    throw new Error('Invalid decrypted fixture backup inventory');
  }
  const files: Record<string, Buffer> = {};
  let total = 0;
  for (const name of names) {
    const value = archive.files[name];
    if (typeof value !== 'string') throw new Error('Invalid decrypted fixture backup file');
    const bytes = Buffer.from(value, 'base64');
    total += bytes.length;
    if (total > maxBytes || bytes.toString('base64') !== value) {
      throw new Error('Invalid decrypted fixture backup content');
    }
    files[name] = bytes;
  }
  return files;
}

export async function writeDecryptedFixtureBackup(directory: string, files: Record<string, Buffer>) {
  await mkdir(directory, { mode: 0o700 });
  for (const name of names) await writeFile(join(directory, name), files[name], { flag: 'wx', mode: 0o600 });
  const check = spawnSync(process.execPath, ['scripts/check-backup-readiness.mts'], {
    env: { ...process.env, BACKUP_DIRECTORY: directory, BACKUP_CAPACITY_PATH: directory,
      BACKUP_MAX_AGE_SECONDS: '3600', BACKUP_MIN_FREE_BYTES: '1' },
    encoding: 'utf8', windowsHide: true,
  });
  if (check.error || check.status !== 0) throw new Error('Decrypted fixture backup integrity check failed');
}
