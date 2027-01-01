import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneFreehold, readStandaloneFreeholds } from '../../src/server/groups/freehold-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone freeholds enforce owner, officer and group-scoped building access', { skip: !connectionString }, async () => {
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
  const ownerId = randomUUID();
  const officerId = randomUUID();
  const outsiderId = randomUUID();
  const characterId = randomUUID();
  const otherCharacterId = randomUUID();
  let freeholdId: string | undefined;
  try {
    await database.public_users.createMany({ data: [ownerId, officerId, outsiderId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Freehold fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `freehold-${groupId}`, name: 'Freehold test group' },
      { id: otherGroupId, slug: `other-${otherGroupId}`, name: 'Other freehold group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: ownerId, role: 'member' },
      { group_id: groupId, user_id: officerId, role: 'officer' },
    ] });
    await database.members.createMany({ data: [
      { id: characterId, group_id: groupId, user_id: ownerId, name: 'Owner character', game_slug: 'aoc' },
      { id: otherCharacterId, group_id: otherGroupId, user_id: ownerId, name: 'Other character', game_slug: 'aoc' },
    ] });

    await assert.rejects(mutateStandaloneFreehold(outsiderId, {
      action: 'create_freehold', group_id: groupId,
      freehold: { name: 'Unauthorized', size: 'small' },
    }), error => error instanceof MemberRequestError && error.status === 403);
    const created = await mutateStandaloneFreehold(ownerId, {
      action: 'create_freehold', group_id: groupId, owner_id: officerId,
      freehold: { name: 'Owner home', size: 'medium', is_public: true, owner_character_id: characterId },
    });
    if (!created || typeof created !== 'object' || !('id' in created)) throw new Error('Freehold creation returned invalid result');
    freeholdId = created.id;
    assert.ok('owner_id' in created);
    assert.equal(created.owner_id, ownerId);
    await assert.rejects(mutateStandaloneFreehold(ownerId, {
      action: 'create_freehold', group_id: groupId,
      freehold: { name: 'Wrong character', size: 'small', owner_character_id: otherCharacterId },
    }), error => error instanceof MemberRequestError && error.status === 400);

    const ownerRows = await readStandaloneFreeholds(ownerId, groupId);
    assert.equal(ownerRows.freeholds.length, 1);
    assert.equal(ownerRows.myFreeholdId, freeholdId);
    const outsiderRows = await readStandaloneFreeholds(outsiderId, groupId);
    assert.deepEqual(outsiderRows.freeholds, []);
    assert.equal(outsiderRows.myFreeholdId, null);
    await assert.rejects(mutateStandaloneFreehold(outsiderId, {
      action: 'update_freehold', group_id: groupId, freehold_id: freeholdId, changes: { name: 'Forged' },
    }), error => error instanceof MemberRequestError && error.status === 403);

    const building = await mutateStandaloneFreehold(ownerId, {
      action: 'add_building', group_id: groupId, freehold_id: freeholdId,
      building: { building_type: 'smelter', tier: 1, usage_fee: 10 },
    });
    assert.ok('freehold_id' in building && 'id' in building);
    assert.equal(building.freehold_id, freeholdId);
    await assert.rejects(mutateStandaloneFreehold(outsiderId, {
      action: 'update_building', group_id: groupId, building_id: building.id, changes: { tier: 2 },
    }), error => error instanceof MemberRequestError && error.status === 403);
    const updatedBuilding = await mutateStandaloneFreehold(officerId, {
      action: 'update_building', group_id: groupId, building_id: building.id,
      changes: { tier: 3, is_guild_accessible: true },
    });
    assert.ok('tier' in updatedBuilding);
    assert.equal(updatedBuilding.tier, 3);
    const updated = await mutateStandaloneFreehold(officerId, {
      action: 'update_freehold', group_id: groupId, freehold_id: freeholdId, changes: { name: 'Officer update' },
    });
    assert.ok('name' in updated);
    assert.equal(updated.name, 'Officer update');
    await assert.rejects(mutateStandaloneFreehold(ownerId, {
      action: 'update_building', group_id: groupId, building_id: building.id, changes: { tier: 4 },
    }), error => error instanceof MemberRequestError && error.status === 400);
    await mutateStandaloneFreehold(officerId, {
      action: 'remove_building', group_id: groupId, building_id: building.id,
    });
    await mutateStandaloneFreehold(officerId, {
      action: 'delete_freehold', group_id: groupId, freehold_id: freeholdId,
    });
    freeholdId = undefined;
    assert.deepEqual((await readStandaloneFreeholds(ownerId, groupId)).freeholds, []);
  } finally {
    if (freeholdId) await database.freeholds.deleteMany({ where: { id: freeholdId } });
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [ownerId, officerId, outsiderId] } } });
  }
});
