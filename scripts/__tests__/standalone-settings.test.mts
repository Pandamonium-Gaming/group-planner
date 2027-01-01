import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from 'pg';
import { setTimeout } from 'node:timers/promises';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneSettings, readStandaloneSettings } from '../../src/server/groups/settings-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';
import { mutateStandaloneGroupGame } from '../../src/server/groups/member-service.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone settings enforce field permissions, signed reviews and atomic validation without Supabase', { skip: !connectionString }, async t => {
  if (!connectionString) throw new Error('Standalone test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.equal(url.pathname, '/group_planner_rehearsal_validation');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  process.env.APP_DATABASE_URL = connectionString;
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const database = getPrisma();
  const groupId = randomUUID();
  const otherGroup = randomUUID();
  const users = Object.fromEntries(['admin', 'officer', 'member', 'trial', 'pending', 'outsider'].map(role => [role, randomUUID()]));
  const mutate = (actor: string, changes: Record<string, unknown>, group = groupId) =>
    mutateStandaloneSettings(users[actor], { action: 'update_group_fields', group_id: group, changes, user_id: users.admin });
  const read = (actor: string, fields: string, group = groupId) => readStandaloneSettings(users[actor], group, 'group_fields', fields);
  const denied = (operation: Promise<unknown>, status = 403) =>
    assert.rejects(operation, (error: unknown) => error instanceof MemberRequestError && error.status === status);
  const ranks = [{ id: 'captain', name: 'Captain', hierarchy: 2 }, { id: 'crew', name: 'Crew', hierarchy: 1 }];
  const webhook = 'https://discord.com/api/webhooks/123456789012345678/local-fixture';
  try {
    await database.public_users.createMany({ data: Object.values(users).map(id => ({ id, discord_id: `fixture-${id}` })) });
    await database.groups.createMany({ data: [groupId, otherGroup].map(id => ({ id, slug: `settings-${id}`, name: 'Local settings', created_by: users.admin })) });
    await database.group_members.createMany({ data: Object.entries(users).filter(([role]) => role !== 'outsider')
      .map(([role, user_id]) => ({ group_id: groupId, user_id, role })) });

    await t.test('membership and field-specific permissions isolate credentials, ranks and recruitment', async () => {
      await mutate('admin', { group_webhook_url: webhook, wowforever_custom_ranks: ranks });
      for (const role of ['pending', 'outsider']) {
        await denied(read(role, 'recruitment_open'));
        await denied(mutate(role, { recruitment_open: true }));
      }
      for (const role of ['member', 'trial']) {
        await denied(read(role, 'group_webhook_url'));
        await denied(read(role, 'wowforever_custom_ranks'));
        const overview = await readStandaloneSettings(users[role], groupId, 'recruitment_overview', null);
        assert.deepEqual(overview.applications, []);
        assert.equal(overview.can_manage_recruitment, false);
        assert.ok(!JSON.stringify(overview).includes('local-fixture'));
      }
      await denied(read('admin', 'group_webhook_url', otherGroup));
      await denied(mutate('admin', { group_webhook_url: null }, otherGroup));
      await denied(read('officer', 'group_webhook_url'));
      await denied(mutate('officer', { group_webhook_url: null }));
      assert.deepEqual(await read('officer', 'wowforever_custom_ranks'), { fields: { wowforever_custom_ranks: ranks } });
      await mutate('officer', { wowforever_ranks_enabled: true, wowforever_custom_ranks: ranks });
      await mutate('officer', { is_public: true, recruitment_open: true, wowforever_recruitment_open: true,
        wowforever_recruitment_message: ' WoW recruitment ', wowforever_public_description: 'Local description', default_role: 'trial', approval_required: false });
      const selected = await read('officer', 'wowforever_recruitment_open,wowforever_recruitment_message,is_public');
      assert.deepEqual(selected.fields, { wowforever_recruitment_open: true, wowforever_recruitment_message: 'WoW recruitment', is_public: true });
    });

    await t.test('saved grants and denials are authoritative; mixed updates are all-or-nothing', async () => {
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'member',
        settings_edit: true, settings_edit_roles: false, recruitment_manage: false } });
      await mutate('member', { group_welcome_webhook_url: webhook, notify_on_events: false });
      assert.deepEqual(await read('member', 'group_welcome_webhook_url'), { fields: { group_welcome_webhook_url: webhook } });
      await denied(mutate('member', { group_welcome_webhook_url: null, wowforever_ranks_enabled: false }));
      await denied(read('member', 'group_webhook_url,wowforever_custom_ranks'));
      assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).group_welcome_webhook_url, webhook);
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'officer', recruitment_manage: false, settings_edit_roles: false } });
      await denied(mutate('officer', { recruitment_open: false }));
      await denied(mutate('officer', { wowforever_custom_ranks: [] }));
      await database.group_permission_overrides.delete({ where: { group_id_role: { group_id: groupId, role: 'officer' } } });
    });

    await t.test('strict fields, types and bounds reject malformed input without partial writes', async () => {
      for (const fields of ['', 'id', 'group_webhook_url,secret', '__proto__']) await denied(read('admin', fields), 400);
      for (const changes of [
        { unknown: true }, { name: 'Injected' }, { notify_on_events: 'true' }, { recruitment_open: null },
        { default_role: 'admin' }, { public_description: 'x'.repeat(10001) },
        { group_webhook_url: 'https://discord.com.evil.example/api/webhooks/id/token' },
        { group_webhook_url: 'http://discord.com/api/webhooks/id/token' },
        { sc_announcement_role_id: '@everyone' }, { wowforever_events_role_id: 123 },
        { wowforever_custom_ranks: null }, { wowforever_custom_ranks: [{ id: 'a', name: '', hierarchy: 1 }] },
        { wowforever_custom_ranks: [ranks[0], ranks[0]] },
        { wowforever_custom_ranks: [{ ...ranks[0], hierarchy: 1.5 }] },
        { wowforever_custom_ranks: [{ ...ranks[0], hierarchy: 0 }] },
        { wowforever_custom_ranks: [{ ...ranks[0], extra: true }] },
      ]) await denied(mutate('admin', { notify_on_events: true, ...changes }), 400);
      await denied(mutate('admin', {}), 400);
      assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).notify_on_events, false);
      await denied(mutateStandaloneSettings(users.admin, { action: 'unknown', group_id: groupId }), 400);
      await denied(readStandaloneSettings(users.admin, 'bad-id', 'group_fields', 'recruitment_open'), 400);
      await denied(readStandaloneSettings(users.admin, groupId, 'unknown', null), 400);
      await mutate('admin', { sc_events_role_id: '123456789012345678', group_webhook_url: null, wowforever_custom_ranks: [] });
    });

    await t.test('application reviews are group-scoped and use server time and signed reviewer without creating membership', async () => {
      const application = await database.recruitment_applications.create({ data: { group_id: groupId, discord_username: 'local applicant', user_id: users.outsider } });
      const foreign = await database.recruitment_applications.create({ data: { group_id: otherGroup, discord_username: 'other applicant' } });
      const review = (actor: string, id: string, status = 'accepted') => mutateStandaloneSettings(users[actor], {
        action: 'update_recruitment_application', group_id: groupId, application_id: id, status,
        reviewed_by: users.admin, reviewed_at: '2000-01-01',
      });
      await denied(review('member', application.id));
      await denied(review('officer', foreign.id), 404);
      await denied(review('officer', randomUUID()), 404);
      await denied(review('officer', application.id, 'pending'), 400);
      const start = Date.now();
      await review('officer', application.id);
      const saved = await database.recruitment_applications.findUniqueOrThrow({ where: { id: application.id } });
      assert.equal(saved.reviewed_by, users.officer);
      assert.equal(saved.status, 'accepted');
      assert.ok(saved.reviewed_at && saved.reviewed_at.getTime() >= start);
      assert.equal(await database.group_members.count({ where: { group_id: groupId, user_id: users.outsider } }), 0);
      // Re-review preserves the released endpoint's behavior.
      await review('officer', application.id, 'rejected');
      const overview = await readStandaloneSettings(users.officer, groupId, 'recruitment_overview', null);
      assert.ok(overview.applications);
      assert.equal(overview.applications.length, 1);
      assert.equal(overview.applications[0].status, 'rejected');
      assert.deepEqual(Object.keys(overview.applications[0]).sort(), [
        'availability', 'character_name', 'created_at', 'discord_username', 'experience',
        'game_slug', 'group_id', 'id', 'message', 'primary_class', 'review_notes',
        'reviewed_at', 'reviewed_by', 'status', 'user_id',
      ]);
      assert.equal((await database.recruitment_applications.findUniqueOrThrow({ where: { id: foreign.id } })).status, 'pending');
    });

    await t.test('database errors roll back settings and audit queue; valid webhook updates attribute the signed actor', async () => {
      const constraint = `fixture_settings_${groupId.replaceAll('-', '')}`;
      await database.$executeRawUnsafe(`ALTER TABLE public.groups ADD CONSTRAINT "${constraint}" CHECK (id <> '${groupId}'::uuid OR notify_on_events = false) NOT VALID`);
      const before = await database.admin_discord_notifications.count({ where: { group_id: groupId } });
      try {
        await assert.rejects(mutate('admin', { group_webhook_url: webhook, notify_on_events: true }));
        assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).group_webhook_url, null);
        assert.equal(await database.admin_discord_notifications.count({ where: { group_id: groupId } }), before);
      } finally { await database.$executeRawUnsafe(`ALTER TABLE public.groups DROP CONSTRAINT "${constraint}"`); }
      await database.admin_discord_notifications.deleteMany({ where: { group_id: groupId } });
      await mutate('member', { group_webhook_url: webhook });
      const alerts = await database.admin_discord_notifications.findMany({ where: { group_id: groupId } });
      assert.ok(alerts.length > 0);
      assert.ok(alerts.every(alert => alert.actor_id === users.member));
    });

    await t.test('removed games cannot regain settings from stale saves; archived and legacy game settings remain editable', async () => {
      await mutateStandaloneGroupGame(users.admin, groupId, 'aoc', 'add');
      await mutateStandaloneGroupGame(users.admin, groupId, 'wowforever', 'add');
      await mutateStandaloneGroupGame(users.admin, groupId, 'wowforever', 'archive');
      await mutate('admin', { wowforever_recruitment_open: true });
      const connection = new Client({ connectionString, statement_timeout: 15000 });
      await connection.connect();
      try {
        await connection.query('BEGIN');
        await connection.query('SELECT public.delete_group_game($1::uuid, $2::text, $3::text, $3::text, $4::uuid)',
          [groupId, 'wowforever', 'WoW Forever', users.admin]);
        const racing = denied(mutate('admin', { wowforever_recruitment_open: true }), 409);
        await setTimeout(60);
        await connection.query('COMMIT');
        await racing;
      } finally {
        await connection.query('ROLLBACK');
        await connection.end();
      }
      await denied(mutate('admin', { wowforever_recruitment_open: true }), 409);
      assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).wowforever_recruitment_open, false);
    });
  } finally {
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroup] } } });
    await database.admin_discord_notifications.deleteMany({ where: { group_id: { in: [groupId, otherGroup] } } });
    await database.admin_discord_notifications.deleteMany({ where: { subject_id: { in: Object.values(users) } } });
    await database.public_users.deleteMany({ where: { id: { in: Object.values(users) } } });
    await database.$disconnect();
  }
});
