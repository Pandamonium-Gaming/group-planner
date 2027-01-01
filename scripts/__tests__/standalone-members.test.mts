import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { MemberRequestError, mutateStandaloneGroupGame, mutateStandaloneMember, readStandaloneMembers, readStandaloneGroupGames } from '../../src/server/groups/member-service.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('standalone membership and character transactions use only local PostgreSQL', { skip: !connectionString }, async t => {
  if (!connectionString) throw new Error('Standalone test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.ok(['/group_planner_rehearsal_validation', '/group_planner_skills_reconcile_20261201'].includes(url.pathname));
  if (url.pathname === '/group_planner_skills_reconcile_20261201') assert.equal(url.port, '55439');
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
  const userIds = Object.values(users);
  const mutate = (actor: string, action: string, data: Record<string, unknown> = {}) =>
    mutateStandaloneMember(users[actor], { action, group_id: groupId, ...data });
  const denied = (operation: Promise<unknown>, status = 403) =>
    assert.rejects(operation, (error: unknown) => error instanceof MemberRequestError && error.status === status);
  const create = async (actor: string, data: Record<string, unknown> = {}, game = 'aoc') => {
    const result = await mutate(actor, 'create_character', { game_slug: game, character: { name: 'Local character', ...data } });
    assert.ok('character' in result && result.character);
    return result.character;
  };
  try {
    await database.public_users.createMany({ data: userIds.map(id => ({ id, discord_id: `fixture-${id}`, display_name: 'Local fixture' })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `members-${groupId}`, name: 'Local membership fixture', created_by: users.admin },
      { id: otherGroup, slug: `other-${otherGroup}`, name: 'Other local fixture', created_by: users.admin },
    ] });
    await database.group_members.createMany({ data: Object.entries(users).filter(([role]) => role !== 'outsider').map(([role, id]) => ({
      group_id: groupId, user_id: id, role, is_creator: role === 'admin',
    })) });

    await t.test('self lookup includes pending applicants; private rosters reject outsiders and pending users', async () => {
      assert.equal((await readStandaloneMembers(users.pending, { groupId, view: 'self' })).membership?.role, 'pending');
      assert.equal((await readStandaloneMembers(users.outsider, { groupId, view: 'self' })).membership, null);
      await denied(readStandaloneMembers(users.outsider, { groupId }));
      await denied(readStandaloneMembers(users.pending, { groupId }));
      await denied(readStandaloneMembers(users.member, { groupId, view: 'memberships', includePending: true }));
      const roster = await readStandaloneMembers(users.admin, { groupId, view: 'memberships', includePending: true });
      assert.equal(roster.members?.length, 5);
      assert.ok(roster.members?.every(row => 'users' in row));
    });

    await t.test('applications are concurrent-safe and approval is limited to managers', async () => {
      await Promise.all([mutate('outsider', 'apply'), mutate('outsider', 'apply')]);
      const application = await database.group_members.findUniqueOrThrow({ where: { group_id_user_id: { group_id: groupId, user_id: users.outsider } } });
      assert.equal(application.role, 'pending');
      await denied(mutate('member', 'accept_member', { membership_id: application.id }));
      const approval = await mutate('officer', 'accept_member', { membership_id: application.id, game_slug: 'wowforever' });
      assert.ok('welcome' in approval);
      assert.ok(approval.welcome);
      if ('welcome' in approval) {
        assert.equal(approval.welcome.groupId, groupId);
        assert.equal(approval.welcome.membershipId, application.id);
        assert.equal(approval.welcome.gameSlug, 'wowforever');
        assert.equal(approval.welcome.discordId, `fixture-${users.outsider}`);
      }
      assert.equal((await database.group_members.findUniqueOrThrow({ where: { id: application.id } })).role, 'trial');
      assert.equal((await database.admin_discord_notifications.findFirstOrThrow({
        where: { group_id: groupId, subject_id: users.outsider, kind: 'member_joined' },
      })).actor_id, users.officer, 'Audit actors must come from the signed session');
      await denied(mutate('officer', 'accept_member', { membership_id: application.id }), 409);
      await mutate('outsider', 'leave');
      await mutate('pending', 'leave');
      await mutate('pending', 'apply');
      await denied(mutate('admin', 'leave'), 409);
    });

    const memberCharacter = await create('member', { is_main: true });
    const trialCharacter = await create('trial');
    const adminCharacter = await create('admin');
    await t.test('WoW skills are validated, persisted and returned without erasing omitted updates', async () => {
      const skills = [{ name: 'Cooking', category: 'secondary', rank: 'expert', current: 200, max: 225 }];
      const character = await create('member', { wow_race: 'Human', wow_class: 'mage',
        wow_main_spec: 'Fire', wow_faction: 'Alliance', wow_skills: skills }, 'wowforever');
      const roster = await readStandaloneMembers(users.member, { groupId, gameSlug: 'wowforever' });
      const row = roster.members?.find(item => item.id === character.id);
      assert.ok(row && 'wow_skills' in row);
      assert.deepEqual(row.wow_skills, skills);
      await mutate('member', 'update_character', { character_id: character.id, changes: { name: 'Updated WoW character' } });
      assert.deepEqual((await database.members.findUniqueOrThrow({ where: { id: character.id } })).wow_skills, skills);
      await denied(mutate('member', 'update_character', { character_id: character.id,
        changes: { wow_skills: [{ ...skills[0], current: 226 }] } }), 400);
      await denied(create('member', { wow_skills: skills }, 'aoc'), 400);
      await mutate('member', 'update_character', { character_id: character.id, changes: { wow_skills: [] } });
      assert.deepEqual((await database.members.findUniqueOrThrow({ where: { id: character.id } })).wow_skills, []);
    });
    await t.test('effective permission grants and denials are enforced without allowing ownership spoofing', async () => {
      await denied(create('member', { user_id: users.admin }));
      await denied(mutate('pending', 'create_character', { character: { name: 'Denied' } }));
      await denied(mutate('trial', 'update_character', { character_id: trialCharacter.id, changes: { name: 'Denied' } }));
      await database.group_permission_overrides.create({ data: {
        group_id: groupId, role: 'trial', characters_create: true, characters_edit_own: true,
        characters_delete_own: true, characters_edit_any: true,
      } });
      await mutate('trial', 'update_character', { character_id: trialCharacter.id, changes: { name: 'Allowed override' } });
      await mutate('trial', 'update_character', { character_id: memberCharacter.id, changes: { name: 'Explicit any override' } });
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'member', characters_create: false } });
      await denied(create('member'));
      await database.group_permission_overrides.delete({ where: { group_id_role: { group_id: groupId, role: 'member' } } });
      await denied(mutate('officer', 'update_character', { character_id: adminCharacter.id, changes: { name: 'Denied' } }));
      await denied(mutate('officer', 'create_character', { character: { name: 'Denied', user_id: users.admin } }));
      await denied(mutate('member', 'update_character', { character_id: memberCharacter.id, changes: { user_id: users.admin } }));
    });

    await t.test('cross-group IDs and administrative escalation are rejected', async () => {
      const foreign = await database.members.create({ data: { group_id: otherGroup, name: 'Other group', user_id: users.member } });
      await denied(mutate('admin', 'delete_character', { character_id: foreign.id }), 404);
      const creator = await database.group_members.findUniqueOrThrow({ where: { group_id_user_id: { group_id: groupId, user_id: users.admin } } });
      await denied(mutate('officer', 'remove_member', { membership_id: creator.id }));
      const member = await database.group_members.findUniqueOrThrow({ where: { group_id_user_id: { group_id: groupId, user_id: users.member } } });
      await denied(mutate('officer', 'update_role', { membership_id: member.id, role: 'admin' }));
      await denied(mutate('admin', 'update_role', { membership_id: member.id, role: 'pending' }), 400);
      await denied(mutate('admin', 'update_character', { character_id: memberCharacter.id, changes: { user_id: users.pending } }));
      await denied(mutate('admin', 'create_character', { character: { name: 'Bad identifier', user_id: 'not-a-uuid' } }), 400);
    });

    await t.test('rejection, automatic approval, role changes and removal preserve the membership workflow', async () => {
      await mutate('outsider', 'apply');
      const application = await database.group_members.findUniqueOrThrow({ where: { group_id_user_id: { group_id: groupId, user_id: users.outsider } } });
      await mutate('admin', 'reject_member', { membership_id: application.id });
      assert.equal((await readStandaloneMembers(users.outsider, { groupId, view: 'self' })).membership, null);
      await database.groups.update({ where: { id: groupId }, data: { approval_required: false, default_role: 'member' } });
      await mutate('outsider', 'apply');
      const approved = await database.group_members.findUniqueOrThrow({ where: { group_id_user_id: { group_id: groupId, user_id: users.outsider } } });
      assert.equal(approved.role, 'member');
      assert.ok(approved.approved_at);
      await mutate('admin', 'update_role', { membership_id: approved.id, role: 'officer' });
      await denied(mutate('officer', 'remove_member', { membership_id: approved.id }));
      await mutate('admin', 'update_user_rank', { target_user_id: users.outsider, rank: 'Veteran' });
      assert.equal((await database.group_members.findUniqueOrThrow({ where: { id: approved.id } })).guild_rank, 'Veteran');
      await mutate('admin', 'remove_member', { membership_id: approved.id });
      await database.groups.update({ where: { id: groupId }, data: { approval_required: true, default_role: 'trial' } });
    });

    await t.test('failed creates roll back main replacement; concurrent mains remain unique', async () => {
      await denied(create('member', { name: '', is_main: true }), 400);
      await denied(create('member', { level: 51 }), 400);
      const constraint = `fixture_${groupId.replaceAll('-', '')}`;
      await database.$executeRawUnsafe(`ALTER TABLE public.members ADD CONSTRAINT "${constraint}" CHECK (group_id <> '${groupId}'::uuid OR name <> 'Rejected by database') NOT VALID`);
      try {
        await assert.rejects(create('member', { name: 'Rejected by database', is_main: true }));
      } finally {
        await database.$executeRawUnsafe(`ALTER TABLE public.members DROP CONSTRAINT "${constraint}"`);
      }
      assert.equal((await database.members.findUniqueOrThrow({ where: { id: memberCharacter.id } })).is_main, true);
      await Promise.all([create('member', { name: 'Concurrent main 1', is_main: true }), create('member', { name: 'Concurrent main 2', is_main: true })]);
      assert.equal(await database.members.count({ where: { group_id: groupId, user_id: users.member, game_slug: 'aoc', is_main: true } }), 1);
      await mutate('admin', 'update_character_rank', { character_id: memberCharacter.id, rank: 'Veteran' });
      assert.equal((await database.members.findUniqueOrThrow({ where: { id: memberCharacter.id } })).rank, 'Veteran');
      assert.equal((await database.group_members.findUniqueOrThrow({ where: { group_id_user_id: { group_id: groupId, user_id: users.member } } })).guild_rank, 'Veteran');
      await mutate('admin', 'update_character', { character_id: memberCharacter.id, changes: { rank: 'Officer', name: 'Atomic rank update' } });
      assert.equal((await database.group_members.findUniqueOrThrow({ where: { group_id_user_id: { group_id: groupId, user_id: users.member } } })).guild_rank, 'Officer');
    });

    await t.test('profession ranks validate and persist atomically', async () => {
      await mutate('member', 'set_profession_rank', { character_id: memberCharacter.id, profession_id: 'mining', rank: '2', level: 10, quality: 25 });
      assert.equal((await database.member_professions.findFirstOrThrow({ where: { member_id: memberCharacter.id } })).rank, 2);
      await denied(mutate('member', 'set_profession_rank', { character_id: memberCharacter.id, profession_id: 'mining', rank: 5 }), 400);
      await denied(mutate('member', 'set_profession_rank', { character_id: memberCharacter.id, profession_id: 'unknown', rank: 1 }), 400);
      await mutate('member', 'set_profession_rank', { character_id: memberCharacter.id, profession_id: 'mining', rank: null });
      assert.equal(await database.member_professions.count({ where: { member_id: memberCharacter.id } }), 0);
    });

    await t.test('WoW validates linked choices and clears changed profession ranks', async () => {
      const wow = await create('member', { wow_race: 'Human', wow_class: 'mage', wow_main_spec: 'Fire',
        wow_faction: 'Alliance', wow_profession_1: 'Alchemy', wow_profession_1_rank: 'expert', is_main: true }, 'wowforever');
      await mutate('member', 'update_character', { character_id: wow.id, changes: { wow_profession_1: 'Mining' } });
      assert.equal((await database.members.findUniqueOrThrow({ where: { id: wow.id } })).wow_profession_1_rank, null);
      await denied(mutate('member', 'update_character', { character_id: wow.id, changes: { wow_main_spec: 'Arms' } }), 400);
      await denied(create('member', { wow_race: 'Human', wow_class: 'mage', wow_main_spec: 'Fire', wow_faction: 'Horde' }, 'wowforever'), 400);
      await denied(mutate('member', 'set_profession_rank', { character_id: wow.id, profession_id: 'mining', rank: 1 }), 400);
    });

    await t.test('disabled games block mutations; invalid subscriber inputs do not partially save', async () => {
      await denied(create('member', { subscriber_tier: 'invalid' }, 'starcitizen'), 400);
      const sc = await create('member', {}, 'starcitizen');
      await denied(mutate('member', 'update_character', { character_id: sc.id, changes: { name: 'Not saved', subscriber_since: 'invalid' } }), 400);
      assert.equal((await database.members.findUniqueOrThrow({ where: { id: sc.id } })).name, 'Local character');
      await denied(mutateStandaloneGroupGame(users.officer, groupId, 'aoc', 'add'));
      await mutateStandaloneGroupGame(users.admin, groupId, 'aoc', 'add');
      await mutateStandaloneGroupGame(users.admin, groupId, 'aoc', 'archive');
      assert.deepEqual(await readStandaloneGroupGames(users.member, groupId), [{ game_slug: 'aoc', archived: true }]);
      await denied(readStandaloneGroupGames(users.pending, groupId));
      await denied(create('member'), 409);
      await denied(mutate('member', 'delete_character', { character_id: memberCharacter.id }), 409);
      await mutateStandaloneGroupGame(users.admin, groupId, 'aoc', 'unarchive');
      await denied(create('member', { wow_race: 'Human', wow_class: 'mage', wow_main_spec: 'Fire' }, 'wowforever'), 409);
      await mutate('member', 'delete_character', { character_id: memberCharacter.id });
      assert.equal(await database.members.findUnique({ where: { id: memberCharacter.id } }), null);
      assert.deepEqual(await readStandaloneGroupGames(users.member, groupId), [{ game_slug: 'aoc', archived: false }]);
    });
  } finally {
    try {
      await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroup] } } });
      await database.public_users.deleteMany({ where: { id: { in: userIds } } });
      await database.admin_discord_notifications.deleteMany({ where: { OR: [
        { group_id: { in: [groupId, otherGroup] } }, { subject_id: { in: userIds } },
      ] } });
    } finally { await database.$disconnect(); }
  }
});
