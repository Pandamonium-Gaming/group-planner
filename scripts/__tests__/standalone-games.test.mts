import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { Client } from 'pg';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { deleteStandaloneGroupGame, GameDeletionError } from '../../src/server/groups/game-service.ts';
import { mutateStandaloneGroupGame, mutateStandaloneMember } from '../../src/server/groups/member-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('standalone forward migrations match the released game-deletion SQL without rewriting applied history', async () => {
  for (const [source, target] of [
    ['019_admin_notification_game_deleted.sql', '20261103000500_game_deleted_notification'],
    ['020_suppress_alert_flag.sql', '20261103000600_suppress_config_alert'],
    ['021_delete_group_game.sql', '20261103000700_delete_group_game'],
    ['022_fix_loaner_trigger.sql', '20261103000800_loaner_search_path'],
    ['023_validate_game_writes.sql', '20261103000900_validate_game_writes'],
  ]) {
    const [released, standalone] = await Promise.all([
      readFile(new URL(`../../supabase/migrations/${source}`, import.meta.url), 'utf8'),
      readFile(new URL(`../../prisma/migrations/${target}/migration.sql`, import.meta.url), 'utf8'),
    ]);
    assert.equal(standalone, released);
  }
});

test('standalone game deletion preserves released behavior and serializes stale writes locally', { skip: !connectionString }, async t => {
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
  const adminId = randomUUID();
  const memberId = randomUUID();
  const matrixId = randomUUID();
  const connection = new Client({ connectionString, statement_timeout: 15000 });
  const createCharacter = (gameSlug = 'starcitizen') => mutateStandaloneMember(memberId, {
    action: 'create_character', group_id: groupId, game_slug: gameSlug, character: { name: 'Local pilot' },
  });
  const denied = (operation: Promise<unknown>, code: string, status: number) =>
    assert.rejects(operation, (error: unknown) => error instanceof GameDeletionError && error.code === code && error.status === status);
  try {
    await connection.connect();
    await database.public_users.createMany({ data: [adminId, memberId].map(id => ({ id, discord_id: `fixture-${id}` })) });
    await database.groups.createMany({ data: [groupId, otherGroup].map(id => ({
      id, slug: `games-${id}`, name: 'Local deletion', created_by: adminId,
    })) });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: adminId, role: 'admin' }, { group_id: groupId, user_id: memberId, role: 'member' },
      { group_id: otherGroup, user_id: adminId, role: 'admin' },
    ] });
    await mutateStandaloneGroupGame(adminId, groupId, 'aoc', 'add');
    await mutateStandaloneGroupGame(adminId, groupId, 'starcitizen', 'add');
    await mutateStandaloneGroupGame(adminId, otherGroup, 'starcitizen', 'add');
    const character = await createCharacter();
    assert.ok('character' in character && character.character);
    const pilot = character.character.id;
    await database.sc_loaner_matrix.create({ data: { id: matrixId, pledged_ship: `fixture-${matrixId}`, loaner_ship: `loaner-${matrixId}`, loaner_type: 'primary' } });
    await database.character_ships.create({ data: { character_id: pilot, ship_id: `fixture-${matrixId}`, ownership_type: 'pledged' } });
    assert.equal(await database.character_ships.count({ where: { character_id: pilot } }), 2);
    const otherPilot = await database.members.create({ data: { group_id: otherGroup, game_slug: 'starcitizen', name: 'Other pilot' } });
    const aoc = await createCharacter('aoc');
    assert.ok('character' in aoc && aoc.character);
    await database.members.create({ data: { group_id: groupId, game_slug: 'star-citizen', name: 'Legacy pilot' } });
    await database.game_ship_permissions.createMany({ data: ['starcitizen', 'star-citizen'].map(game_slug => ({ group_id: groupId, game_slug })) });
    await database.recruitment_applications.createMany({ data: [null, 'aoc', 'starcitizen', 'star-citizen'].map(game_slug => ({
      group_id: groupId, discord_username: 'local applicant', game_slug,
    })) });
    await database.groups.update({ where: { id: groupId }, data: {
      sc_webhook_url: 'https://discord.com/api/webhooks/123/private-fixture', sc_recruitment_open: true, sc_custom_ranks: [{ id: 'rank', name: 'Pilot' }],
    } });
    await database.admin_discord_notifications.deleteMany({ where: { group_id: groupId } });

    await t.test('deletion requires an administrator, archive, registry name and another remaining game', async () => {
      await denied(deleteStandaloneGroupGame(memberId, groupId, 'starcitizen', 'Star Citizen'), 'game_forbidden', 403);
      await denied(deleteStandaloneGroupGame(adminId, groupId, 'toString', 'Wrong'), 'game_not_found', 404);
      await denied(deleteStandaloneGroupGame(adminId, groupId, 'ror', 'Return of Reckoning'), 'game_not_found', 404);
      await denied(deleteStandaloneGroupGame(adminId, groupId, 'starcitizen', 'Star Citizen'), 'game_not_archived', 409);
      await mutateStandaloneGroupGame(adminId, groupId, 'starcitizen', 'archive');
      await denied(deleteStandaloneGroupGame(adminId, groupId, 'starcitizen', 'Wrong'), 'game_confirmation', 400);
      await mutateStandaloneGroupGame(adminId, otherGroup, 'starcitizen', 'archive');
      await denied(deleteStandaloneGroupGame(adminId, otherGroup, 'starcitizen', 'Star Citizen'), 'game_last', 409);
      assert.equal(await database.members.count({ where: { group_id: groupId } }), 3);
    });

    await t.test('database failure rolls back deletions, configuration and audit creation', async () => {
      const constraint = `fixture_game_${groupId.replaceAll('-', '')}`;
      await database.$executeRawUnsafe(`ALTER TABLE public.admin_discord_notifications ADD CONSTRAINT "${constraint}" CHECK (group_id <> '${groupId}'::uuid OR kind <> 'game_deleted') NOT VALID`);
      try {
        await assert.rejects(deleteStandaloneGroupGame(adminId, groupId, 'starcitizen', 'Star Citizen'));
        assert.equal(await database.members.count({ where: { group_id: groupId } }), 3);
        assert.equal(await database.character_ships.count({ where: { character_id: pilot } }), 2);
        assert.equal((await database.groups.findUniqueOrThrow({ where: { id: groupId } })).sc_recruitment_open, true);
        assert.equal(await database.group_games.count({ where: { group_id: groupId } }), 2);
      } finally { await database.$executeRawUnsafe(`ALTER TABLE public.admin_discord_notifications DROP CONSTRAINT "${constraint}"`); }
    });

    await t.test('permanent deletion removes only the target game, preserves untagged applications and emits one signed alert', async () => {
      assert.deepEqual(await deleteStandaloneGroupGame(adminId, groupId, 'starcitizen', 'Star Citizen'), { success: true });
      assert.equal(await database.members.count({ where: { group_id: groupId } }), 1);
      assert.ok(await database.members.findUnique({ where: { id: aoc.character.id } }));
      assert.ok(await database.members.findUnique({ where: { id: otherPilot.id } }));
      assert.equal(await database.character_ships.count({ where: { character_id: pilot } }), 0);
      assert.equal(await database.game_ship_permissions.count({ where: { group_id: groupId } }), 0);
      const applications = await database.recruitment_applications.findMany({ where: { group_id: groupId } });
      assert.deepEqual(applications.map(row => row.game_slug).sort(), ['aoc', null].sort());
      const group = await database.groups.findUniqueOrThrow({ where: { id: groupId } });
      assert.equal(group.sc_webhook_url, null);
      assert.equal(group.sc_recruitment_open, false);
      const notifications = await database.admin_discord_notifications.findMany({ where: { group_id: groupId } });
      assert.equal(notifications.length, 1);
      assert.equal(notifications[0].kind, 'game_deleted');
      assert.equal(notifications[0].actor_id, adminId);
      assert.equal(JSON.stringify(notifications).includes('private-fixture'), false);
    });

    await t.test('removed games reject stale service and direct SQL writes; remaining games and legacy groups still work', async () => {
      await assert.rejects(createCharacter(), (error: unknown) =>
        error instanceof MemberRequestError && error.status === 409 && error.code === 'game_not_enabled');
      await assert.rejects(database.members.create({ data: { group_id: groupId, name: 'Stale pilot', game_slug: 'starcitizen' } }));
      await assert.rejects(database.recruitment_applications.create({ data: { group_id: groupId, discord_username: 'stale', game_slug: 'starcitizen' } }));
      await createCharacter('aoc');
      const legacy = randomUUID();
      await database.groups.create({ data: { id: legacy, slug: `games-${legacy}`, name: 'Legacy local group', created_by: adminId } });
      try {
        await database.members.create({ data: { group_id: legacy, game_slug: 'starcitizen', name: 'Legacy allowed' } });
      } finally {
        await database.groups.delete({ where: { id: legacy } });
        await database.admin_discord_notifications.deleteMany({ where: { group_id: legacy } });
      }
    });

    await t.test('stale character creation waits for deletion and is refused after the deletion commits', async () => {
      await mutateStandaloneGroupGame(adminId, groupId, 'starcitizen', 'add');
      await mutateStandaloneGroupGame(adminId, groupId, 'starcitizen', 'archive');
      await connection.query('BEGIN');
      await connection.query('SELECT public.delete_group_game($1,$2,$3,$4,$5)', [groupId, 'starcitizen', 'Star Citizen', 'Star Citizen', adminId]);
      const staleClient = new Client({ connectionString, statement_timeout: 15000 });
      await staleClient.connect();
      try {
        const pid = (await staleClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const stale = staleClient.query("INSERT INTO public.members(group_id, name, game_slug) VALUES ($1,'Stale pilot','starcitizen')", [groupId]);
        const rejected = assert.rejects(stale, (error: unknown) =>
          error instanceof Error && error.message === 'GAME_NOT_ENABLED');
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const locks = await connection.query<{ blocked: boolean }>('SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked', [pid]);
          if (locks.rows[0].blocked) { blocked = true; break; }
          await setTimeout(10);
        }
        await connection.query('COMMIT');
        await rejected;
        assert.ok(blocked, 'The stale SQL insert must actually wait for the uncommitted deletion');
      } finally {
        await connection.query('ROLLBACK');
        await staleClient.end();
      }
      assert.equal(await database.members.count({ where: { group_id: groupId, game_slug: 'starcitizen' } }), 0);
    });
  } finally {
    try {
      await connection.query('ROLLBACK');
      await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroup] } } });
      await database.public_users.deleteMany({ where: { id: { in: [adminId, memberId] } } });
      await database.sc_loaner_matrix.deleteMany({ where: { id: matrixId } });
      await database.admin_discord_notifications.deleteMany({ where: { OR: [
        { group_id: { in: [groupId, otherGroup] } }, { subject_id: { in: [adminId, memberId] } },
      ] } });
    } finally { await connection.end(); await database.$disconnect(); }
  }
});
