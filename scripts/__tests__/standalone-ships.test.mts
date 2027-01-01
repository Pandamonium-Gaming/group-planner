import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { MemberRequestError, mutateStandaloneMember } from '../../src/server/groups/member-service.ts';
import { mutateStandaloneShip, readStandaloneShips } from '../../src/server/groups/ship-service.ts';
import { maintainStandaloneCharacterShips } from '../../src/server/groups/ship-maintenance.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('standalone ships and subscriber changes are authorized, atomic and local', { skip: !connectionString }, async t => {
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
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 1, 15, 12) });
  const database = getPrisma();
  const groupId = randomUUID();
  const otherGroup = randomUUID();
  const users = Object.fromEntries(['admin', 'officer', 'member', 'trial', 'pending', 'outsider'].map(role => [role, randomUUID()]));
  const userIds = Object.values(users);
  const mutate = (action: string, characterId: string, changes: Record<string, unknown> = {}) =>
    mutateStandaloneMember(users.member, { action, group_id: groupId, character_id: characterId, changes, ...changes });
  const denied = (operation: Promise<unknown>, status = 403) =>
    assert.rejects(operation, (error: unknown) => error instanceof MemberRequestError && error.status === status);
  const addShip = (actor: string, characterId: string, shipId = '100i', ownership = 'pledged') =>
    mutateStandaloneShip(users[actor], { group_id: groupId, character_id: characterId, ship_id: shipId, ownership_type: ownership }, 'add');
  const create = async (data: Record<string, unknown> = {}) => {
    const result = await mutateStandaloneMember(users.member, {
      action: 'create_character', group_id: groupId, game_slug: 'starcitizen', character: { name: 'Local subscriber', ...data },
    });
    assert.ok('character' in result && result.character);
    return result.character;
  };
  const shipIds = async (characterId: string, ownership = 'subscriber') =>
    (await database.character_ships.findMany({ where: { character_id: characterId, ownership_type: ownership }, orderBy: { ship_id: 'asc' } })).map(row => row.ship_id);
  let matrixIds: string[] = [];
  try {
    await database.public_users.createMany({ data: userIds.map(id => ({ id, discord_id: `fixture-${id}` })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `ships-${groupId}`, name: 'Local ships', created_by: users.admin },
      { id: otherGroup, slug: `ships-${otherGroup}`, name: 'Other ships', created_by: users.admin },
    ] });
    await database.group_members.createMany({ data: Object.entries(users).filter(([role]) => role !== 'outsider')
      .map(([role, userId]) => ({ group_id: groupId, user_id: userId, role })) });
    const own = await create();
    const adminCharacter = await database.members.create({ data: { group_id: groupId, user_id: users.admin, name: 'Admin', game_slug: 'starcitizen' } });
    const trialCharacter = await database.members.create({ data: { group_id: groupId, user_id: users.trial, name: 'Trial', game_slug: 'starcitizen' } });
    const foreign = await database.members.create({ data: { group_id: otherGroup, user_id: users.member, name: 'Foreign', game_slug: 'starcitizen' } });
    await database.members.create({ data: { group_id: groupId, user_id: users.member, name: 'Not a spaceship', game_slug: 'aoc' } });

    await t.test('overview is membership gated, game scoped and uses only signed UUID ownership', async () => {
      await denied(readStandaloneShips(users.pending, groupId));
      await denied(readStandaloneShips(users.outsider, groupId));
      await denied(readStandaloneShips(users.member, groupId, 'aoc'), 400);
      const overview = await readStandaloneShips(users.member, groupId);
      assert.equal(overview.characters.length, 3);
      assert.deepEqual(overview.ownCharacterIds, [own.id]);
      assert.ok(overview.characters.every(character => character.game_slug === 'starcitizen' && character.group_id === groupId));
    });

    await t.test('ship mutations enforce minimum role, overrides, target hierarchy and group isolation', async () => {
      await denied(addShip('pending', own.id));
      await denied(addShip('outsider', own.id));
      await denied(addShip('member', foreign.id), 404);
      await denied(addShip('member', adminCharacter.id));
      await denied(addShip('trial', trialCharacter.id));
      await denied(addShip('member', own.id, 'not-a-ship'), 400);
      await denied(addShip('member', own.id, '100i', 'invalid'), 400);
      await database.game_ship_permissions.create({ data: { group_id: groupId, game_slug: 'starcitizen', min_role: 'officer' } });
      await denied(addShip('member', own.id));
      await database.game_ship_permissions.deleteMany({ where: { group_id: groupId } });
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'member', ships_create: false } });
      await denied(addShip('member', own.id));
      await database.group_permission_overrides.deleteMany({ where: { group_id: groupId, role: 'member' } });
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'officer',
        ships_create: true, ships_edit_any: true, ships_delete_any: true } });
      await denied(addShip('officer', adminCharacter.id));
      const ship = await addShip('officer', own.id);
      assert.ok('ship' in ship && ship.ship);
      await denied(addShip('member', own.id), 409);
      await denied(mutateStandaloneShip(users.member, { group_id: otherGroup, ship_record_id: ship.ship.id }, 'delete'));
      await mutateStandaloneShip(users.member, { group_id: groupId, ship_record_id: ship.ship.id }, 'delete');
      assert.deepEqual(await shipIds(own.id, 'pledged'), []);
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'member', ships_delete_own: false } });
      const next = await addShip('member', own.id);
      assert.ok('ship' in next && next.ship);
      await denied(mutateStandaloneShip(users.member, { group_id: groupId, ship_record_id: next.ship.id }, 'delete'));
      await database.group_permission_overrides.deleteMany({ where: { group_id: groupId, role: 'member' } });
      await database.game_ship_permissions.create({ data: { group_id: groupId, game_slug: 'starcitizen', min_role: 'officer' } });
      await denied(mutate('update_character', own.id, { subscriber_tier: 'centurion' }));
      await database.game_ship_permissions.deleteMany({ where: { group_id: groupId } });
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'member', ships_edit_own: false } });
      await denied(mutate('update_character', own.id, { subscriber_tier: 'centurion' }));
      await database.group_permission_overrides.deleteMany({ where: { group_id: groupId, role: 'member' } });
    });

    await t.test('pledge triggers keep shared loaners until the last pledge is removed', async () => {
      matrixIds = [randomUUID(), randomUUID()];
      await database.sc_loaner_matrix.createMany({ data: [
        { id: matrixIds[0], pledged_ship: '100i', loaner_ship: 'aurora-mr', loaner_type: 'primary' },
        { id: matrixIds[1], pledged_ship: '125a', loaner_ship: 'aurora-mr', loaner_type: 'primary' },
      ] });
      const first = await create();
      const one = await addShip('member', first.id);
      const two = await addShip('member', first.id, '125a');
      assert.ok('ship' in one && one.ship && 'ship' in two && two.ship);
      assert.deepEqual(await shipIds(first.id, 'loaner'), ['aurora-mr']);
      await mutateStandaloneShip(users.member, { group_id: groupId, ship_record_id: one.ship.id }, 'delete');
      assert.deepEqual(await shipIds(first.id, 'loaner'), ['aurora-mr']);
      await mutateStandaloneShip(users.member, { group_id: groupId, ship_record_id: two.ship.id }, 'delete');
      assert.deepEqual(await shipIds(first.id, 'loaner'), []);
      await addShip('member', first.id);
      await mutate('delete_character', first.id);
      assert.equal(await database.character_ships.count({ where: { character_id: first.id } }), 0, 'Character deletion must cascade safely over pledges and their loaners');
    });

    await t.test('subscriber creation enforces ship edit permissions and the minimum role atomically', async () => {
      const before = await database.members.findMany({ where: { group_id: groupId }, orderBy: { id: 'asc' } });
      await database.group_permission_overrides.create({ data: { group_id: groupId, role: 'member', ships_edit_own: false } });
      try {
        await denied(create({ subscriber_tier: 'imperator', is_main: true }));
        assert.deepEqual(await database.members.findMany({ where: { group_id: groupId }, orderBy: { id: 'asc' } }), before);
      } finally { await database.group_permission_overrides.deleteMany({ where: { group_id: groupId, role: 'member' } }); }
      await database.game_ship_permissions.create({ data: { group_id: groupId, game_slug: 'starcitizen', min_role: 'officer' } });
      try {
        await denied(create({ subscriber_tier: 'centurion', is_main: true }));
        assert.deepEqual(await database.members.findMany({ where: { group_id: groupId }, orderBy: { id: 'asc' } }), before);
      } finally { await database.game_ship_permissions.deleteMany({ where: { group_id: groupId } }); }
    });

    const subscriber = await create({ subscriber_tier: 'imperator', subscriber_since: '2026-01-01T00:00:00.000Z', is_main: true });
    await t.test('tier creation, downgrade, clearing and explicit resync reconcile exactly without touching owned ships', async () => {
      assert.equal(subscriber.subscriber_ships_month, '2026-02');
      assert.deepEqual(await shipIds(subscriber.id), ['starlancer-max', 'starlancer-tac']);
      await addShip('member', subscriber.id, 'starlancer-max', 'pledged');
      await addShip('member', subscriber.id, '100i', 'in-game');
      await mutate('update_character', subscriber.id, { subscriber_tier: 'centurion' });
      assert.deepEqual(await shipIds(subscriber.id), ['starlancer-max']);
      await database.character_ships.deleteMany({ where: { character_id: subscriber.id, ownership_type: 'subscriber' } });
      await mutate('sync_subscriber_tier', subscriber.id, { new_tier: 'centurion', old_tier: 'imperator', force: true });
      assert.deepEqual(await shipIds(subscriber.id), ['starlancer-max']);
      await mutate('update_character', subscriber.id, { subscriber_tier: null });
      assert.deepEqual(await shipIds(subscriber.id), []);
      assert.equal((await database.members.findUniqueOrThrow({ where: { id: subscriber.id } })).subscriber_ships_month, null);
      assert.deepEqual(await shipIds(subscriber.id, 'pledged'), ['starlancer-max']);
      assert.deepEqual(await shipIds(subscriber.id, 'in-game'), ['100i']);
      await denied(mutate('sync_subscriber_tier', subscriber.id, { new_tier: 'imperator' }), 409);
    });

    await t.test('unknown months fail without changing tier, character fields, main status or ships', async () => {
      t.mock.timers.setTime(Date.UTC(2026, 10, 15, 12));
      await denied(create({ subscriber_tier: 'imperator', is_main: true }), 409);
      await denied(mutate('update_character', subscriber.id, { subscriber_tier: 'imperator', name: 'Must roll back', is_main: false }), 409);
      const unchanged = await database.members.findUniqueOrThrow({ where: { id: subscriber.id } });
      assert.equal(unchanged.name, 'Local subscriber');
      assert.equal(unchanged.is_main, true);
      assert.equal(unchanged.subscriber_tier, null);
      assert.deepEqual(await shipIds(subscriber.id), []);
      await mutate('update_character', subscriber.id, { name: 'Name changes still work', subscriber_tier: null, subscriber_ships_month: null });
      await denied(mutate('update_character', subscriber.id, { subscriber_ships_month: '2026-11' }), 400);
      t.mock.timers.setTime(Date.UTC(2026, 1, 15, 12));
    });

    await t.test('database errors roll back both ship reconciliation and the character update', async () => {
      await mutate('update_character', subscriber.id, { subscriber_tier: 'centurion' });
      const constraint = `fixture_${groupId.replaceAll('-', '')}`;
      await database.$executeRawUnsafe(`ALTER TABLE public.character_ships ADD CONSTRAINT "${constraint}" CHECK (character_id <> '${subscriber.id}'::uuid OR ownership_type <> 'subscriber' OR ship_id <> 'starlancer-tac') NOT VALID`);
      try {
        await assert.rejects(mutate('update_character', subscriber.id, { subscriber_tier: 'imperator', name: 'Must not save' }));
        const row = await database.members.findUniqueOrThrow({ where: { id: subscriber.id } });
        assert.equal(row.subscriber_tier, 'centurion');
        assert.equal(row.name, 'Name changes still work');
        assert.deepEqual(await shipIds(subscriber.id), ['starlancer-max']);
      } finally { await database.$executeRawUnsafe(`ALTER TABLE public.character_ships DROP CONSTRAINT "${constraint}"`); }
      await Promise.all([
        mutate('update_character', subscriber.id, { subscriber_tier: 'imperator' }),
        mutate('update_character', subscriber.id, { subscriber_tier: 'centurion' }),
      ]);
      const current = await database.members.findUniqueOrThrow({ where: { id: subscriber.id } });
      assert.deepEqual(await shipIds(subscriber.id), current.subscriber_tier === 'centurion' ? ['starlancer-max'] : ['starlancer-max', 'starlancer-tac']);
    });

    await t.test('maintenance reconciles stale loaners and monthly perks atomically, retaining manually added loaners', async () => {
      await addShip('member', subscriber.id, '125a');
      await addShip('member', subscriber.id, '100i', 'loaner');
      await database.character_ships.create({ data: { character_id: subscriber.id, ship_id: 'sabre', ownership_type: 'loaner', notes: 'Auto-granted loaner (old matrix)' } });
      await database.character_ships.deleteMany({ where: { character_id: subscriber.id, ownership_type: 'subscriber' } });
      await maintainStandaloneCharacterShips(subscriber.id);
      assert.deepEqual(await shipIds(subscriber.id, 'loaner'), ['100i', 'aurora-mr']);
      assert.ok((await shipIds(subscriber.id)).includes('starlancer-max'));
      const before = await database.character_ships.findMany({ where: { character_id: subscriber.id }, orderBy: { id: 'asc' } });
      t.mock.timers.setTime(Date.UTC(2026, 10, 15, 12));
      const stored = await database.members.findUniqueOrThrow({ where: { id: subscriber.id } });
      await denied(mutate('sync_subscriber_tier', subscriber.id, { new_tier: stored.subscriber_tier }), 409);
      assert.deepEqual(await database.members.findUniqueOrThrow({ where: { id: subscriber.id } }), stored);
      assert.deepEqual(await database.character_ships.findMany({ where: { character_id: subscriber.id }, orderBy: { id: 'asc' } }), before);
      await mutate('update_character', subscriber.id, { name: 'Still editable', subscriber_tier: stored.subscriber_tier, subscriber_ships_month: stored.subscriber_ships_month });
      await denied(maintainStandaloneCharacterShips(subscriber.id), 409);
      assert.deepEqual(await database.character_ships.findMany({ where: { character_id: subscriber.id }, orderBy: { id: 'asc' } }), before);
      await mutate('update_character', subscriber.id, { subscriber_tier: null });
      assert.deepEqual(await shipIds(subscriber.id), []);
    });

    await t.test('legacy Star Citizen configuration supports ships, subscriber changes and maintenance', async () => {
      t.mock.timers.setTime(Date.UTC(2026, 1, 15, 12));
      const character = await create();
      await database.group_games.create({ data: { group_id: groupId, game_slug: 'star-citizen', archived: false } });
      try {
        const created = await create({ subscriber_tier: 'centurion' });
        assert.deepEqual(await shipIds(created.id), ['starlancer-max']);
        const ship = await addShip('member', character.id, '125a');
        assert.ok('ship' in ship && ship.ship);
        await mutate('update_character', character.id, { subscriber_tier: 'centurion' });
        await mutate('update_character', character.id, { subscriber_tier: null });
        await database.game_ship_permissions.create({ data: { group_id: groupId, game_slug: 'star-citizen', min_role: 'officer' } });
        await denied(addShip('member', character.id));
        await denied(mutateStandaloneShip(users.member, { group_id: groupId, ship_record_id: ship.ship.id }, 'delete'));
        await denied(mutate('update_character', character.id, { subscriber_tier: 'centurion' }));

        await database.game_ship_permissions.create({ data: { group_id: groupId, game_slug: 'starcitizen', min_role: 'member' } });
        await mutateStandaloneShip(users.member, { group_id: groupId, ship_record_id: ship.ship.id }, 'delete');
        await mutate('update_character', character.id, { subscriber_tier: 'centurion' });
        await database.character_ships.deleteMany({ where: { character_id: character.id, ownership_type: 'subscriber' } });
        assert.deepEqual(await maintainStandaloneCharacterShips(character.id), { skipped: false });
        assert.deepEqual(await shipIds(character.id), ['starlancer-max']);
        await database.game_ship_permissions.delete({ where: { group_id_game_slug: { group_id: groupId, game_slug: 'starcitizen' } } });
        await denied(mutate('update_character', character.id, { subscriber_tier: null }));

        await database.group_games.update({ where: { group_id_game_slug: { group_id: groupId, game_slug: 'star-citizen' } }, data: { archived: true } });
        await denied(addShip('admin', character.id), 409);
        await denied(mutate('update_character', character.id, { subscriber_tier: null }), 409);
        assert.deepEqual(await maintainStandaloneCharacterShips(character.id), { skipped: true });
      } finally {
        await database.game_ship_permissions.deleteMany({ where: { group_id: groupId } });
        await database.group_games.deleteMany({ where: { group_id: groupId } });
      }
    });

    await t.test('archived games prohibit both ship mutations and subscriber changes', async () => {
      await database.group_games.create({ data: { group_id: groupId, game_slug: 'starcitizen', archived: true } });
      await denied(addShip('admin', own.id), 409);
      await denied(mutate('update_character', subscriber.id, { subscriber_tier: 'centurion' }), 409);
      assert.deepEqual(await maintainStandaloneCharacterShips(subscriber.id), { skipped: true });
    });
  } finally {
    try {
      await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroup] } } });
      await database.public_users.deleteMany({ where: { id: { in: userIds } } });
      await database.sc_loaner_matrix.deleteMany({ where: { id: { in: matrixIds } } });
      await database.admin_discord_notifications.deleteMany({ where: { OR: [
        { group_id: { in: [groupId, otherGroup] } }, { subject_id: { in: userIds } },
      ] } });
    } finally { await database.$disconnect(); }
  }
});
