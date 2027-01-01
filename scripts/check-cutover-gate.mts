import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export type CutoverEvidence = {
  createdAt: string;
  coordinatedWriteFreeze: boolean;
  tableCount: number;
  icons: number;
  archiveSha256: string;
};

export function evaluateCutoverGate(env: Record<string, string | undefined>, evidence: CutoverEvidence) {
  const missing: string[] = [];
  if (env.GP_SOURCE_WRITES_FROZEN !== '1') missing.push('source writes frozen');
  if (env.GP_CUTOVER_APPROVED !== '1') missing.push('explicit cutover approval');
  if (env.GP_DESTINATION_REHEARSAL_PASSED !== '1') missing.push('destination rehearsal');
  if (env.GP_R2_RECOVERY_PASSED !== '1') missing.push('R2 recovery rehearsal');
  if (env.GP_REAL_OAUTH_PASSED !== '1') missing.push('real Discord OAuth acceptance');
  if (env.GP_REAL_DISCORD_TEST_APPROVED !== '1') missing.push('real Discord alert test approval');
  if (!evidence.coordinatedWriteFreeze) missing.push('coordinated source write freeze');
  if (!Number.isSafeInteger(evidence.tableCount) || evidence.tableCount < 1) missing.push('snapshot table inventory');
  if (!Number.isSafeInteger(evidence.icons) || evidence.icons < 0) missing.push('snapshot icon inventory');
  if (!/^[a-f0-9]{64}$/.test(evidence.archiveSha256)) missing.push('snapshot archive checksum');
  const captured = Date.parse(evidence.createdAt);
  if (!Number.isFinite(captured) || evidence.createdAt !== new Date(captured).toISOString()) missing.push('snapshot capture time');
  if (!env.GP_CUTOVER_WINDOW?.trim()) missing.push('cutover window');
  if (!env.GP_CUTOVER_ROLLBACK_TARGET?.trim()) missing.push('rollback target');
  if (!env.GP_R2_ACCOUNT_ID || !/^[a-f0-9]{32}$/.test(env.GP_R2_ACCOUNT_ID)) missing.push('R2 account ID');
  if (!env.GP_R2_BUCKET || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.GP_R2_BUCKET)) missing.push('R2 bucket');
  if (env.GP_REAL_DISCORD_TEST_APPROVED === '1'
    && !/^https:\/\/discord\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(env.GP_DISCORD_ALERT_URL ?? '')) {
    missing.push('approved Discord alert destination');
  }
  missing.push('independent verification of snapshot, destination and recovery evidence');
  return missing;
}

async function evidencePath(value: string) {
  if (!isAbsolute(value)) throw new Error('Cutover evidence path must be absolute');
  const backupRoot = resolve(root, '.backups');
  const rootInfo = await lstat(backupRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Backup root must be a regular directory');
  const realRoot = await realpath(backupRoot);
  const absolute = resolve(value);
  const parent = await realpath(dirname(absolute));
  const resolved = resolve(parent, basename(absolute));
  const relativePath = relative(realRoot, resolved);
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error('Cutover evidence must be stored under the protected backup directory');
  }
  const info = await lstat(resolved);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw new Error('Invalid cutover evidence file');
  return resolved;
}

async function main() {
  const pathValue = process.env.GP_CUTOVER_EVIDENCE_FILE;
  if (!pathValue) throw new Error('GP_CUTOVER_EVIDENCE_FILE is required');
  const path = await evidencePath(pathValue);
  const evidence = JSON.parse(await readFile(path, 'utf8')) as Partial<CutoverEvidence>;
  if (!evidence || typeof evidence.createdAt !== 'string'
    || typeof evidence.coordinatedWriteFreeze !== 'boolean'
    || typeof evidence.tableCount !== 'number' || typeof evidence.icons !== 'number'
    || typeof evidence.archiveSha256 !== 'string') {
    throw new Error('Invalid cutover evidence format');
  }
  const missing = evaluateCutoverGate(process.env, evidence as CutoverEvidence);
  console.error(`Cutover blocked: ${missing.join(', ')}.`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch(error => {
    console.error(error instanceof Error ? error.message : 'Cutover gate failed');
    process.exitCode = 1;
  });
}
