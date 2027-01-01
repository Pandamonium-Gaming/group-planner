import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planExpiredBackupPairs, type VerifiedBackupMarker } from '../backup-retention-plan.mts';

const now = Date.parse('2026-12-27T12:00:00.000Z');
const day = 24 * 60 * 60 * 1000;
const id = (character: string) => character.repeat(64);
const marker = (name: string, data: string, age: number): VerifiedBackupMarker => {
  const published = now - age * day;
  return {
    markerSnapshotId: id(name), dataSnapshotId: id(data),
    capturedAt: new Date(published - 120_000).toISOString(),
    verifiedAt: new Date(published - 60_000).toISOString(),
    publishedAt: new Date(published).toISOString(),
  };
};
const inventory = (...entries: VerifiedBackupMarker[]) =>
  [...new Set(entries.flatMap(entry => [entry.markerSnapshotId, entry.dataSnapshotId]))];

test('retention keeps boundary pairs and only plans deletion of old unshared data', () => {
  const newest = marker('a', 'b', 0);
  const boundary = marker('c', 'd', 30);
  const old = marker('e', 'f', 31);
  const unmarked = id('1');
  assert.deepEqual(planExpiredBackupPairs([old, boundary, newest], [...inventory(old, boundary, newest), unmarked], now), {
    markerSnapshotIds: [old.markerSnapshotId], dataSnapshotIds: [old.dataSnapshotId],
  });
});

test('retention preserves shared data and the newest marker even after missed runs', () => {
  const newest = marker('a', 'b', 40);
  const oldShared = marker('c', 'b', 41);
  const oldOther = marker('d', 'e', 42);
  assert.deepEqual(planExpiredBackupPairs([oldOther, newest, oldShared], inventory(newest, oldShared, oldOther), now), {
    markerSnapshotIds: [oldShared.markerSnapshotId, oldOther.markerSnapshotId],
    dataSnapshotIds: [oldOther.dataSnapshotId],
  });
});

test('retention refuses incomplete or ambiguous marker inventories', () => {
  const first = marker('a', 'b', 1);
  const second = marker('c', 'd', 1);
  assert.throws(() => planExpiredBackupPairs([first], [first.markerSnapshotId], now), /incomplete/);
  assert.throws(() => planExpiredBackupPairs([first, second], inventory(first, second), now), /ambiguous/);
  assert.throws(() => planExpiredBackupPairs([first, first], inventory(first), now), /incomplete/);
  assert.throws(() => planExpiredBackupPairs([], [], now), /verified markers/);
  assert.throws(() => planExpiredBackupPairs([{ ...first, publishedAt: new Date(now + 1).toISOString() }],
    inventory(first), now), /incomplete/);
  assert.throws(() => planExpiredBackupPairs([{ ...first, capturedAt: first.publishedAt }], inventory(first), now),
    /incomplete/);
  const overlapping = { ...second, dataSnapshotId: first.markerSnapshotId };
  assert.throws(() => planExpiredBackupPairs([first, overlapping], inventory(first, overlapping), now), /overlap/);
  assert.deepEqual(planExpiredBackupPairs([first], inventory(first), now), { markerSnapshotIds: [], dataSnapshotIds: [] });
});

test('pair-aware fixture plan preserves restorable boundary data through pruning',
  { skip: !process.env.GP_RESTIC_REHEARSAL_BINARY }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'gp-paired-retention-'));
    const binary = process.env.GP_RESTIC_REHEARSAL_BINARY;
    if (!binary) throw new Error('Synthetic Restic binary is required');
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^(RESTIC_|AWS_)/i.test(key)) delete env[key];
    Object.assign(env, {
      RESTIC_REPOSITORY: join(root, 'repository'), RESTIC_PASSWORD: randomBytes(32).toString('hex'), TZ: 'UTC',
    });
    const run = (...args: string[]) => {
      const result = spawnSync(binary, ['--no-cache', ...args], { env, encoding: 'utf8', windowsHide: true });
      if (result.error || result.status !== 0) throw new Error(`Synthetic Restic ${args[0]} failed`, { cause: result.error });
      return result.stdout;
    };
    const snapshot = (directory: string, time: number) => {
      const output = run('backup', '--json', '--time', new Date(time).toISOString().slice(0, 19).replace('T', ' '), directory);
      const summaries = output.trim().split(/\r?\n/).map(line => JSON.parse(line) as {
        message_type?: string; snapshot_id?: string;
      }).filter(line => line.message_type === 'summary');
      const snapshotId = summaries[0]?.snapshot_id;
      if (summaries.length !== 1 || typeof snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(snapshotId)) {
        throw new Error('Synthetic Restic snapshot ID missing');
      }
      return snapshotId;
    };
    const snapshotPath = (path: string) => process.platform === 'win32'
      ? `/${path.replace(':', '').replaceAll('\\', '/')}` : path;
    try {
      run('init');
      const instant = Math.floor(Date.now() / 1000) * 1000;
      const entries: VerifiedBackupMarker[] = [];
      const paths = new Map<string, string>();
      for (const age of [31, 30, 0]) {
        const published = instant - age * day;
        const dataDirectory = join(root, `data-${age}`);
        const markerDirectory = join(root, `marker-${age}`);
        await mkdir(dataDirectory);
        await mkdir(markerDirectory);
        await writeFile(join(dataDirectory, 'data.txt'), `synthetic data ${age}`);
        const dataSnapshotId = snapshot(dataDirectory, published - 120_000);
        const fields = {
          dataSnapshotId, capturedAt: new Date(published - 120_000).toISOString(),
          verifiedAt: new Date(published - 60_000).toISOString(),
          publishedAt: new Date(published).toISOString(), dataPath: snapshotPath(dataDirectory),
        };
        await writeFile(join(markerDirectory, 'verified.json'), JSON.stringify(fields));
        const markerSnapshotId = snapshot(markerDirectory, published);
        entries.push({ ...fields, markerSnapshotId });
        paths.set(markerSnapshotId, snapshotPath(markerDirectory));
      }
      const extraDirectory = join(root, 'unmarked');
      await mkdir(extraDirectory);
      await writeFile(join(extraDirectory, 'data.txt'), 'unmarked fixture');
      const extraId = snapshot(extraDirectory, instant - 40 * day);
      const list = () => (JSON.parse(run('snapshots', '--json')) as { id: string }[]).map(entry => entry.id);
      const plan = planExpiredBackupPairs(entries, list(), instant);
      assert.deepEqual(plan, { markerSnapshotIds: [entries[0].markerSnapshotId], dataSnapshotIds: [entries[0].dataSnapshotId] });
      run('forget', ...plan.markerSnapshotIds);
      run('forget', ...plan.dataSnapshotIds);
      run('prune');
      run('check', '--read-data');
      const remaining = list();
      assert.ok(remaining.includes(extraId));
      assert.ok(remaining.includes(entries[1].markerSnapshotId));
      assert.ok(remaining.includes(entries[1].dataSnapshotId));
      assert.ok(!remaining.includes(entries[0].markerSnapshotId));
      assert.ok(!remaining.includes(entries[0].dataSnapshotId));
      const markerTarget = join(root, 'restored-marker');
      const dataTarget = join(root, 'restored-data');
      run('restore', `${entries[1].markerSnapshotId}:${paths.get(entries[1].markerSnapshotId)}`, '--target', markerTarget, '--verify');
      const restored = JSON.parse(await readFile(join(markerTarget, 'verified.json'), 'utf8')) as {
        dataSnapshotId: string; dataPath: string;
      };
      assert.equal(restored.dataSnapshotId, entries[1].dataSnapshotId);
      run('restore', `${restored.dataSnapshotId}:${restored.dataPath}`, '--target', dataTarget, '--verify');
      assert.equal(await readFile(join(dataTarget, 'data.txt'), 'utf8'), 'synthetic data 30');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
