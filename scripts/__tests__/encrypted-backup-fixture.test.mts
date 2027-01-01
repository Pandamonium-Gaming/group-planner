import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { decryptFixtureBackup, encryptFixtureBackup, writeDecryptedFixtureBackup } from '../encrypted-backup-fixture.mts';

test('fixture encryption authenticates backup contents and rejects incomplete sources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'encrypted-backup-fixture-'));
  const source = join(root, 'source');
  const destination = join(root, 'restored');
  const key = randomBytes(32);
  const contents = Buffer.from('synthetic private fixture');
  const names = ['globals.sql', 'database.dump', 'icons.json'];
  const digest = createHash('sha256').update(contents).digest('hex');
  try {
    await mkdir(source);
    for (const name of names) await writeFile(join(source, name), contents);
    await writeFile(join(source, 'manifest.json'), JSON.stringify({
      format: 2, completedAt: new Date().toISOString(),
      files: names.map(name => ({ name, bytes: contents.length, sha256: digest })),
    }));
    const encrypted = await encryptFixtureBackup(source, key);
    assert.equal(encrypted.includes(contents), false);
    assert.notDeepEqual(await encryptFixtureBackup(source, key), encrypted);
    assert.throws(() => decryptFixtureBackup(encrypted, randomBytes(32)));
    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] ^= 1;
    assert.throws(() => decryptFixtureBackup(tampered, key));
    assert.throws(() => decryptFixtureBackup(encrypted.subarray(0, encrypted.length - 1), key));
    await writeDecryptedFixtureBackup(destination, decryptFixtureBackup(encrypted, key));
    for (const name of names) assert.deepEqual(await readFile(join(destination, name)), contents);
    await assert.rejects(writeDecryptedFixtureBackup(destination, decryptFixtureBackup(encrypted, key)));
    await writeFile(join(source, 'database.dump'), 'tampered');
    await assert.rejects(encryptFixtureBackup(source, key), /integrity check failed/);
  } finally {
    key.fill(0);
    await rm(root, { recursive: true, force: true });
  }
});

test('fixture upload failure leaves no restored backup and sends no plaintext', async () => {
  const root = await mkdtemp(join(tmpdir(), 'failed-backup-upload-'));
  const source = join(root, 'source');
  const destination = join(root, 'restored');
  const contents = Buffer.from('synthetic private upload fixture');
  const digest = createHash('sha256').update(contents).digest('hex');
  const names = ['globals.sql', 'database.dump', 'icons.json'];
  let uploaded = Buffer.alloc(0);
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      uploaded = Buffer.concat(chunks);
      response.writeHead(403, { 'Content-Type': 'application/xml' });
      response.end('<Error><Code>AccessDenied</Code><Message>Denied</Message></Error>');
    });
  });
  try {
    await mkdir(source);
    for (const name of names) await writeFile(join(source, name), contents);
    await writeFile(join(source, 'manifest.json'), JSON.stringify({
      format: 2, completedAt: new Date().toISOString(),
      files: names.map(name => ({ name, bytes: contents.length, sha256: digest })),
    }));
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const code = await new Promise<number | null>((ok, fail) => {
      const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts', 'rehearse-encrypted-backup.mts')], {
        env: {
          ...process.env, S3_ENDPOINT: `http://127.0.0.1:${address.port}`, S3_REGION: 'garage',
          S3_ACCESS_KEY: 'synthetic', S3_SECRET_KEY: 'synthetic',
          GP_ONLINE_BACKUP_DIRECTORY: source, GP_DECRYPTED_BACKUP_DIRECTORY: destination,
        },
        windowsHide: true, stdio: 'ignore',
      });
      child.on('error', fail);
      child.on('close', ok);
    });
    assert.notEqual(code, 0);
    assert.ok(uploaded.length > 0);
    assert.equal(uploaded.includes(contents), false);
    await assert.rejects(readFile(join(destination, 'manifest.json')), { code: 'ENOENT' });
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    await rm(root, { recursive: true, force: true });
  }
});
