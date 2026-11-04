import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneCaravan, readStandaloneCaravans } from '../../src/server/groups/caravan-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
function resultRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object result');
  return value as Record<string, unknown>;
}

test('standalone caravans enforce group membership, creator permissions and escort ownership', { skip: !connectionString }, async () => {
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
  let caravanId: string | undefined;
  let waypointId: string | undefined;
  try {
    await database.public_users.createMany({ data: [ownerId, officerId, outsiderId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Caravan fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `caravan-${groupId}`, name: 'Caravan test group' },
      { id: otherGroupId, slug: `other-${otherGroupId}`, name: 'Other caravan group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: ownerId, role: 'member' },
      { group_id: groupId, user_id: officerId, role: 'officer' },
    ] });
    await database.members.createMany({ data: [
      { id: characterId, group_id: groupId, user_id: ownerId, name: 'Owner character', game_slug: 'aoc' },
      { id: otherCharacterId, group_id: otherGroupId, user_id: ownerId, name: 'Other group character', game_slug: 'aoc' },
    ] });

    await assert.rejects(readStandaloneCaravans(outsiderId, groupId),
      error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneCaravan(outsiderId, {
      action: 'create_caravan', group_id: groupId,
      caravan: { title: 'Unauthorized', caravan_type: 'guild', origin_node: 'A', destination_node: 'B', departure_at: new Date().toISOString() },
    }), error => error instanceof MemberRequestError && error.status === 403);

    const created = resultRecord(await mutateStandaloneCaravan(ownerId, {
      action: 'create_caravan', group_id: groupId, created_by: officerId,
      caravan: {
        title: 'Guild supply run', caravan_type: 'guild', origin_node: 'Start', destination_node: 'End',
        departure_at: new Date(Date.now() + 86400000).toISOString(),
      },
    }));
    if (typeof created.id !== 'string') throw new Error('Caravan creation returned invalid result');
    caravanId = created.id;
    assert.equal(created.created_by, ownerId);
    const rows = await readStandaloneCaravans(ownerId, groupId);
    assert.equal(rows.caravans.length, 1);
    assert.equal(rows.caravans[0].title, 'Guild supply run');
    await assert.rejects(mutateStandaloneCaravan(ownerId, {
      action: 'update_caravan', group_id: otherGroupId, caravan_id: caravanId, changes: { title: 'Cross-group' },
    }), error => error instanceof MemberRequestError && error.status === 404);
    await assert.rejects(mutateStandaloneCaravan(outsiderId, {
      action: 'update_caravan', group_id: groupId, caravan_id: caravanId, changes: { title: 'Forged' },
    }), error => error instanceof MemberRequestError && error.status === 403);

    await assert.rejects(mutateStandaloneCaravan(ownerId, {
      action: 'sign_up_as_escort', group_id: groupId, caravan_id: caravanId, character_id: otherCharacterId,
    }), error => error instanceof MemberRequestError && error.status === 403);
    const escort = resultRecord(await mutateStandaloneCaravan(ownerId, {
      action: 'sign_up_as_escort', group_id: groupId, caravan_id: caravanId, character_id: characterId,
      role: 'lead_escort',
    }));
    assert.equal(escort.user_id, ownerId);
    assert.equal(escort.role, 'lead_escort');
    await assert.rejects(mutateStandaloneCaravan(officerId, {
      action: 'confirm_escort', group_id: groupId, escort_id: escort.id,
    }), error => error instanceof MemberRequestError && error.status === 403);
    await mutateStandaloneCaravan(ownerId, {
      action: 'confirm_escort', group_id: groupId, escort_id: escort.id,
    });
    const updatedCaravan = resultRecord(await mutateStandaloneCaravan(officerId, {
      action: 'update_status', group_id: groupId, caravan_id: caravanId, status: 'completed',
    }));
    assert.equal(updatedCaravan.status, 'completed');
    assert.ok(updatedCaravan.completed_at instanceof Date);
    await assert.rejects(mutateStandaloneCaravan(ownerId, {
      action: 'update_status', group_id: groupId, caravan_id: caravanId, status: 'invalid',
    }), error => error instanceof MemberRequestError && error.status === 400);

    const waypoint = resultRecord(await mutateStandaloneCaravan(ownerId, {
      action: 'add_waypoint', group_id: groupId, caravan_id: caravanId,
      waypoint: { order_index: 1, location_name: 'Rest stop', is_danger_zone: false },
    }));
    if (typeof waypoint.id !== 'string') throw new Error('Waypoint creation returned invalid result');
    waypointId = waypoint.id;
    await assert.rejects(mutateStandaloneCaravan(outsiderId, {
      action: 'remove_waypoint', group_id: groupId, waypoint_id: waypointId,
    }), error => error instanceof MemberRequestError && error.status === 403);
    await mutateStandaloneCaravan(officerId, {
      action: 'remove_waypoint', group_id: groupId, waypoint_id: waypointId,
    });
    waypointId = undefined;

    await mutateStandaloneCaravan(ownerId, {
      action: 'withdraw_escort', group_id: groupId, caravan_id: caravanId, character_id: characterId,
    });
    await mutateStandaloneCaravan(officerId, {
      action: 'update_caravan', group_id: groupId, caravan_id: caravanId, changes: { title: 'Officer update' },
    });
    assert.equal((await readStandaloneCaravans(ownerId, groupId)).caravans[0].title, 'Officer update');
  } finally {
    if (waypointId) await database.caravan_waypoints.deleteMany({ where: { id: waypointId } });
    if (caravanId) await database.caravan_events.deleteMany({ where: { id: caravanId } });
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [ownerId, officerId, outsiderId] } } });
  }
});
