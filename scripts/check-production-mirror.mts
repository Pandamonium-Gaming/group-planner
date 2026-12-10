import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { assertManifestsMatch, readTableManifest, validateRehearsalTarget } from './rehearse-postgres.mts';
import { getPrisma } from '../src/server/data/prisma.ts';
import { findUserProfileById } from '../src/server/users/user-profile-repository.ts';
import { findStandaloneGroupBySlug, listStandalonePublicGroups } from '../src/server/groups/group-repository.ts';
import { getGroupPermissionsSnapshot } from '../src/server/permissions/group-permissions-service.ts';
import { DEFAULT_ROLE_PERMISSIONS } from '../src/lib/permissions.ts';

async function run() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const directory = resolve(process.argv[2] || '');
  const backupPath = relative(resolve(root, '.backups'), directory);
  if (!process.argv[2] || isAbsolute(backupPath) || backupPath === '..' || backupPath.startsWith(`..${sep}`) || !backupPath) {
    throw new Error('Provide a specific production snapshot directory inside .backups');
  }
  const target = validateRehearsalTarget(process.env.REHEARSAL_PRODUCTION_DATABASE_URL || '', 'production');
  const adjustments = JSON.parse(await readFile(resolve(directory, 'schema-adjustments.json'), 'utf8'));
  assert.equal(adjustments.source, 'production');
  const expected = JSON.parse(await readFile(resolve(directory, 'source-manifest.json'), 'utf8'));
  const client = new Client({ connectionString: target.href, connectionTimeoutMillis: 15000 });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='120s'");
    const actual = await readTableManifest(client);
    assertManifestsMatch(expected, actual);
    const loginTables = (await client.query("SELECT to_regclass('auth.users') AS users, to_regclass('auth.sessions') AS sessions")).rows[0];
    assert.deepEqual(loginTables, { users: null, sessions: null });
    assert.equal((await client.query(`
      SELECT count(*)::int AS count FROM pg_constraint c
      WHERE c.connamespace='public'::regnamespace AND NOT c.convalidated
    `)).rows[0].count, 0);
    assert.equal((await client.query(`
      SELECT has_function_privilege('authenticated', 'public.save_site_admin_discord_webhook(text,uuid)', 'EXECUTE') AS allowed
    `)).rows[0].allowed, false);
    await client.query('COMMIT');
    console.log(`Production mirror verified read-only: ${Object.keys(actual).length} tables match the saved snapshot; constraints valid; Supabase login tables absent; private RPC access revoked.`);
    console.log('This is a point-in-time application-data snapshot, not an ongoing sync or complete storage/auth backup.');
  } finally { await client.end(); }

  // Enforce read-only connections for the real Prisma services as well.
  target.searchParams.set('options', '-c default_transaction_read_only=on');
  process.env.APP_DATABASE_URL = target.href;
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const database = getPrisma();
  try {
    const readonly = await database.$queryRaw<{ value: string }[]>`SELECT current_setting('default_transaction_read_only') AS value`;
    assert.equal(readonly[0].value, 'on');
    const users = await database.public_users.findMany({
      select: { id: true, discord_id: true, display_name: true, timezone: true },
    });
    for (const user of users) {
      const profile = await findUserProfileById(user.id);
      assert.equal(profile?.id, user.id);
      assert.equal(profile?.discord_id, user.discord_id);
      assert.equal(profile?.display_name, user.display_name);
      assert.equal(profile?.timezone, user.timezone || 'UTC');
    }
    const groups = await database.groups.findMany({ select: { id: true, slug: true, is_public: true } });
    for (const group of groups) {
      const found = await findStandaloneGroupBySlug(group.slug);
      assert.equal(found?.id, group.id);
      assert.equal(Object.keys(found || {}).some(key => key.includes('webhook')), false);
    }
    const publicGroups = await listStandalonePublicGroups();
    assert.deepEqual(publicGroups.map(row => row.id).sort(), groups.filter(row => row.is_public).map(row => row.id).sort());
    const memberships = await database.group_members.findMany({
      where: { user_id: { not: null } }, select: { group_id: true, user_id: true, role: true },
    });
    const permissionColumns = await database.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='group_permission_overrides'
        AND column_name IN ('events_manage_rsvps', 'guild_bank_manage')`;
    const currentPermissionSchema = permissionColumns.length === 2;
    for (const membership of memberships) {
      assert.ok(membership.user_id);
      assert.ok(membership.group_id);
      if (!currentPermissionSchema) continue;
      const snapshot = await getGroupPermissionsSnapshot(membership.group_id, [membership.user_id]);
      assert.equal(snapshot?.userId, membership.user_id);
      assert.equal(snapshot?.role, membership.role);
      if (membership.role === 'trial') {
        const override = await database.group_permission_overrides.findUnique({
          where: { group_id_role: { group_id: membership.group_id, role: 'trial' } },
          select: { characters_create: true },
        });
        assert.equal(snapshot?.permissions.includes('characters_create'),
          override?.characters_create ?? DEFAULT_ROLE_PERMISSIONS.trial.has('characters_create'));
      }
    }
    console.log(`Read-only Prisma parity passed for ${users.length} profiles and ${groups.length} groups without Supabase credentials.`);
    if (currentPermissionSchema) console.log(`Current-schema permission parity passed for ${memberships.length} memberships.`);
    else console.log(`Permission-service parity not run: pristine snapshot predates standalone event permission columns. ${memberships.length} memberships remain unchanged; current-schema permission checks run against the synthetic validation database.`);
  } finally { await database.$disconnect(); }
}

run().catch(error => {
  console.error(error instanceof Error ? error.message : 'Production mirror validation failed');
  process.exitCode = 1;
});
