import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export async function backupFileIntegrity(path: string) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    if (!Number.isSafeInteger(bytes)) throw new Error('Backup file is too large to represent safely');
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}
