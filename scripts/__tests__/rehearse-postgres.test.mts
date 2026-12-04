import assert from 'node:assert/strict';
import test from 'node:test';
import { assertManifestsMatch, standaloneRestoreList, validateExternalForeignKeys, validateRehearsalUrls } from '../rehearse-postgres.mts';

const source = 'postgresql://postgres:placeholder@db.uphtjyfuuhhekvwtzgon.supabase.co/postgres';
const target = 'postgresql://postgres:placeholder@127.0.0.1:55439/group_planner_rehearsal';

test('allows only development to the isolated local rehearsal target', () => {
  assert.equal(validateRehearsalUrls(source, target).target.hostname, '127.0.0.1');
  for (const invalid of [
    target.replace('127.0.0.1', 'example.com'),
    target.replace('group_planner_rehearsal', 'postgres'),
    target.replace('postgresql:', 'https:'),
    `${target}?host=example.com`,
    `${target}?dbname=postgres`,
    `${target}#unexpected`,
  ]) assert.throws(() => validateRehearsalUrls(source, invalid));
  assert.throws(() => validateRehearsalUrls(source.replace('uphtjyfuuhhekvwtzgon', 'yrwgqjjwmsryhyvybyqe'), target));
  assert.throws(() => validateRehearsalUrls(`${source}?host=example.com`, target));
  const pooled = new URL(source);
  pooled.hostname = 'aws-0-eu-west-2.pooler.supabase.com';
  pooled.username = 'postgres.uphtjyfuuhhekvwtzgon';
  assert.doesNotThrow(() => validateRehearsalUrls(pooled.href, target));
  pooled.hostname = 'db.yrwgqjjwmsryhyvybyqe.supabase.co';
  assert.throws(() => validateRehearsalUrls(pooled.href, target));
});

test('verifies exact table inventory, counts and content rather than counts alone', () => {
  const manifest = { users: { count: 2, digest: 'original' } };
  assert.doesNotThrow(() => assertManifestsMatch(manifest, manifest));
  assert.throws(() => assertManifestsMatch(manifest, {}));
  assert.throws(() => assertManifestsMatch(manifest, { users: { count: 2, digest: 'changed' } }));
  assert.throws(() => assertManifestsMatch(manifest, { users: { count: 3, digest: 'original' } }));
});

test('requires explicit production selection and a separate empty local mirror target', () => {
  const production = source.replace('uphtjyfuuhhekvwtzgon', 'yrwgqjjwmsryhyvybyqe');
  const mirror = target.replace('group_planner_rehearsal', 'group_planner_production_mirror');
  const snapshot = target.replace('group_planner_rehearsal', 'group_planner_production_snapshot_validation');
  assert.doesNotThrow(() => validateRehearsalUrls(production, mirror, 'production'));
  assert.doesNotThrow(() => validateRehearsalUrls(production, snapshot, 'production'));
  assert.throws(() => validateRehearsalUrls(source, snapshot));
  assert.throws(() => validateRehearsalUrls(production, mirror));
  assert.throws(() => validateRehearsalUrls(source, mirror, 'production'));
  assert.throws(() => validateRehearsalUrls(production, target, 'production'));
  assert.throws(() => validateRehearsalUrls(production, `${mirror}?host=example.com`, 'production'));
  const wrongDatabase = new URL(production);
  wrongDatabase.pathname = '/other';
  assert.throws(() => validateRehearsalUrls(wrongDatabase.href, mirror, 'production'));
  const pooled = new URL(production);
  pooled.hostname = 'aws-0-eu-west-2.pooler.supabase.com';
  pooled.username = 'postgres.yrwgqjjwmsryhyvybyqe';
  assert.doesNotThrow(() => validateRehearsalUrls(pooled.href, mirror, 'production'));
  pooled.hostname = 'example.com';
  assert.throws(() => validateRehearsalUrls(pooled.href, mirror, 'production'));
});

test('omits only the inspected Supabase auth user foreign key, preserving the original archive', () => {
  const key = {
    table_name: 'users', constraint_name: 'users_id_fkey',
    definition: 'FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE',
  };
  const other = '101; 2606 5000 FK CONSTRAINT public members members_user_id_fkey postgres';
  const auth = '102; 2606 5001 FK CONSTRAINT public users users_id_fkey postgres';
  const list = `; Archive\n${other}\n${auth}\n`;
  assert.equal(standaloneRestoreList(list, [key]), `; Archive\n${other}\n; ${auth}\n`);
  assert.equal(standaloneRestoreList(list, []), list);
  assert.throws(() => standaloneRestoreList(other, [key]));
  assert.throws(() => validateExternalForeignKeys([{ ...key, table_name: 'members' }]));
  assert.throws(() => validateExternalForeignKeys([{ ...key, definition: 'FOREIGN KEY (id) REFERENCES storage.objects(id)' }]));
});
