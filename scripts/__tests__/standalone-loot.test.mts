import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneLoot, readStandaloneLoot } from '../../src/server/groups/loot-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('standalone loot enforces group scope and atomically reconciles DKP and loot', { skip: !connectionString }, async () => {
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
  const otherGroupId = randomUUID();
  const memberId = randomUUID();
  const officerId = randomUUID();
  const outsiderId = randomUUID();
  const characterId = randomUUID();
  const otherCharacterId = randomUUID();
  const siegeId = randomUUID();
  try {
    await database.public_users.createMany({ data: [memberId, officerId, outsiderId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Loot fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `loot-${groupId}`, name: 'Loot test group' },
      { id: otherGroupId, slug: `other-loot-${otherGroupId}`, name: 'Other loot group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: memberId, role: 'member' },
      { group_id: groupId, user_id: officerId, role: 'officer' },
    ] });
    await database.members.createMany({ data: [
      { id: characterId, group_id: groupId, user_id: memberId, name: 'Loot character', game_slug: 'aoc' },
      { id: otherCharacterId, group_id: otherGroupId, user_id: outsiderId, name: 'Out of group', game_slug: 'aoc' },
    ] });
    await database.loot_systems.create({ data: {
      group_id: groupId, name: 'Raid DKP', system_type: 'dkp', starting_points: 25, is_active: true,
    } });
    await database.siege_events.create({ data: {
      id: siegeId, group_id: groupId, title: 'Siege loot test', siege_type: 'node_attack',
      target_name: 'Loot node', starts_at: new Date(Date.now() + 86400000),
      created_by: officerId,
    } });
    const system = await database.loot_systems.findUniqueOrThrow({ where: { group_id: groupId } });

    const initial = await readStandaloneLoot(memberId, groupId);
    assert.equal(initial.lootSystem?.name, 'Raid DKP');
    assert.equal(initial.leaderboard.length, 0);
    await assert.rejects(readStandaloneLoot(outsiderId, groupId),
      error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneLoot(memberId, {
      action: 'create_system', group_id: groupId, system: { name: 'Second', system_type: 'dkp' },
    }), error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneLoot(officerId, {
      action: 'record_loot', group_id: groupId, loot: {
        item_name: 'Forged sword', item_rarity: 'invalid', awarded_to: otherCharacterId,
      },
    }), error => error instanceof MemberRequestError && error.status === 400);

    await mutateStandaloneLoot(officerId, {
      action: 'award_points', group_id: groupId,
      adjustment: { character_id: characterId, amount: 20, reason: 'Raid attendance' },
    });
    assert.equal((await database.dkp_points.findUniqueOrThrow({
      where: { loot_system_id_character_id: { loot_system_id: system.id, character_id: characterId } },
    })).current_points, 45);

    await Promise.all([0, 1, 2].map(() => mutateStandaloneLoot(officerId, {
      action: 'award_points', group_id: groupId,
      adjustment: { character_id: characterId, amount: 1, reason: 'Concurrent award' },
    })));
    assert.equal((await database.dkp_points.findUniqueOrThrow({
      where: { loot_system_id_character_id: { loot_system_id: system.id, character_id: characterId } },
    })).current_points, 48);

    await assert.rejects(mutateStandaloneLoot(officerId, {
      action: 'award_bulk_points', group_id: groupId, character_ids: [characterId, otherCharacterId],
      amount: 4, reason: 'Bulk test',
    }), error => error instanceof MemberRequestError && error.status === 404);
    const current = await database.dkp_points.findUniqueOrThrow({
      where: { loot_system_id_character_id: { loot_system_id: system.id, character_id: characterId } },
    });
    assert.equal(current.current_points, 48);
    await mutateStandaloneLoot(officerId, {
      action: 'award_bulk_points', group_id: groupId, character_ids: [characterId],
      amount: 4, reason: 'Bulk test',
    });

    await assert.rejects(mutateStandaloneLoot(officerId, {
      action: 'record_loot', group_id: groupId, loot: {
        item_name: 'Too expensive', item_rarity: 'epic', awarded_to: characterId, dkp_cost: 1000,
      },
    }), error => error instanceof MemberRequestError && error.status === 400);
    assert.equal(await database.loot_history.count({ where: { loot_system_id: system.id } }), 0);

    await mutateStandaloneLoot(officerId, {
      action: 'record_loot', group_id: groupId, loot: {
        item_name: 'Siege sword', item_rarity: 'epic', awarded_to: characterId,
        dkp_cost: 10, siege_id: siegeId, source_name: 'Test siege',
      },
    });
    const pending = await mutateStandaloneLoot(officerId, {
      action: 'record_loot', group_id: groupId, loot: {
        item_name: 'Unassigned drop', item_rarity: 'rare',
      },
    }) as { loot: { id: string } };
    await assert.rejects(mutateStandaloneLoot(officerId, {
      action: 'distribute_loot', group_id: groupId, loot_id: pending.loot.id,
      character_id: otherCharacterId, dkp_cost: 5,
    }), error => error instanceof MemberRequestError && error.status === 404);
    await mutateStandaloneLoot(officerId, {
      action: 'distribute_loot', group_id: groupId, loot_id: pending.loot.id,
      character_id: '', dkp_cost: 0,
    });

    const final = await readStandaloneLoot(memberId, groupId);
    assert.equal(final.leaderboard[0].current_points, 42);
    assert.equal(final.lootHistory.length, 2);
    assert.equal(final.lootHistory[1].awarded_to_character?.name, 'Loot character');
    assert.equal(await database.dkp_transactions.count({
      where: { dkp_points: { loot_system_id: system.id }, created_by: officerId },
    }), 6);
    assert.equal(await database.dkp_transactions.count({
      where: { loot_id: final.lootHistory[1].id, amount: -10 },
    }), 1);
    assert.equal(final.lootHistory[0].distributed_at !== undefined, true);
  } finally {
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [memberId, officerId, outsiderId] } } });
  }
});
