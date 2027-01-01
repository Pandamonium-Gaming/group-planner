import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { MAX_GROUP_ICON_BYTES } from '../../src/server/groups/icon-validation.ts';
import { readIconArchive } from '../read-icon-archive.mts';

test('reads existing compact icon archives across chunks and rejects malformed records', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'icon-archive-'));
  const path = join(directory, 'icons.json');
  const collect = async () => {
    const records: unknown[] = [];
    for await (const record of readIconArchive(path)) records.push(record);
    return records;
  };
  try {
    await writeFile(path, JSON.stringify({ format: 1, objects: [] }));
    assert.deepEqual(await collect(), []);
    const entries = [{ text: `${'x'.repeat(65_530)}\\"},{\u{1f30d}` }, { nested: { value: '}' } }];
    await writeFile(path, JSON.stringify({ format: 1, objects: entries }));
    assert.deepEqual(await collect(), entries);
    const largest = { bytes: Buffer.alloc(MAX_GROUP_ICON_BYTES).toString('base64') };
    await writeFile(path, JSON.stringify({ format: 1, objects: [largest] }));
    assert.deepEqual(await collect(), [largest]);
    for (const invalid of [
      '{"format":2,"objects":[]}', '{"format":1,"objects":[{},]}', '{"format":1,"objects":[{}',
      '{"format":1,"objects":[{"broken":}]}', '{"format":1,"objects":[]}extra',
    ]) {
      await writeFile(path, invalid);
      await assert.rejects(collect());
    }
    await writeFile(path, `{"format":1,"objects":[{"bytes":"${'x'.repeat(7 * 1024 * 1024)}"}]}`);
    await assert.rejects(collect(), /entry is too large/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('streams a large multi-icon archive without retaining the whole file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'icon-archive-memory-'));
  const path = join(directory, 'icons.json');
  try {
    const handle = await open(path, 'wx');
    try {
      await handle.writeFile('{"format":1,"objects":[');
      const record = JSON.stringify({ bytes: 'x'.repeat(1024 * 1024) });
      for (let i = 0; i < 128; i++) await handle.writeFile(`${i ? ',' : ''}${record}`);
      await handle.writeFile(']}');
    } finally {
      await handle.close();
    }
    const moduleUrl = pathToFileURL(resolve('scripts', 'read-icon-archive.mts')).href;
    const code = `
      const { readIconArchive } = await import(process.argv[1]);
      const before = process.memoryUsage().rss;
      let count = 0;
      for await (const entry of readIconArchive(process.argv[2])) {
        if (typeof entry.bytes !== 'string' || entry.bytes.length !== 1024 * 1024) throw new Error('Bad record');
        count++;
      }
      console.log(JSON.stringify({ count, peakIncrease: process.resourceUsage().maxRSS * 1024 - before }));
    `;
    const result = spawnSync(process.execPath, ['--max-old-space-size=64', '--import', 'tsx',
      '--input-type=module', '-e', code, moduleUrl, path], {
      encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    const actual = JSON.parse(result.stdout) as { count: number; peakIncrease: number };
    assert.equal(actual.count, 128);
    assert.ok(actual.peakIncrease < 112 * 1024 * 1024, `Peak memory increased by ${actual.peakIncrease} bytes`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
