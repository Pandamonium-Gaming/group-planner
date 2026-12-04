import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneSiege, readStandaloneSieges } from '../../src/server/groups/siege-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone sieges enforce group permissions, signup ownership and roster scope', { skip: !connectionString }, async () => {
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
  const memberId = randomUUID();
  const trialId = randomUUID();
  const characterId = randomUUID();
  const otherCharacterId = randomUUID();
  let siegeId: string | undefined;
  try {
    await database.public_users.createMany({ data: [ownerId, memberId, trialId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Siege fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `siege-${groupId}`, name: 'Siege test group' },
      { id: otherGroupId, slug: `other-${otherGroupId}`, name: 'Other siege group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: ownerId, role: 'member' },
      { group_id: groupId, user_id: memberId, role: 'member' },
      { group_id: groupId, user_id: trialId, role: 'trial' },
    ] });
    await database.members.createMany({ data: [
      { id: characterId, group_id: groupId, user_id: memberId, name: 'In-scope', game_slug: 'aoc' },
      { id: otherCharacterId, group_id: otherGroupId, user_id: memberId, name: 'Out-of-scope', game_slug: 'aoc' },
    ] });

    await assert.rejects(readStandaloneSieges(trialId, groupId), error =>
      error instanceof MemberRequestError && error.status === 403);
    const created = await mutateStandaloneSiege(ownerId, {
      action: 'create_siege', group_id: groupId, created_by: trialId,
      siege: {
        title: 'PostgreSQL siege', description: 'Fixture event', siege_type: 'castle_attack',
        target_name: 'Test keep', starts_at: '2026-11-10T18:00:00.000Z',
      },
    });
    if (!created || typeof created !== 'object' || !('id' in created)) throw new Error('Siege creation returned invalid result');
    siegeId = created.id;
    assert.ok('created_by' in created);
    assert.equal(created.created_by, ownerId);
    assert.equal((await readStandaloneSieges(memberId, groupId)).length, 1);
    await assert.rejects(mutateStandaloneSiege(trialId, {
      action: 'update_siege', group_id: groupId, siege_id: siegeId, changes: { title: 'Not allowed' },
    }), error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneSiege(memberId, {
      action: 'sign_up', group_id: groupId, siege_id: siegeId, character_id: otherCharacterId, role: 'frontline',
    }), error => error instanceof MemberRequestError && error.status === 404);
    const signup = await mutateStandaloneSiege(memberId, {
      action: 'sign_up', group_id: groupId, siege_id: siegeId, character_id: characterId,
      role: 'frontline', note: 'Ready',
    });
    assert.ok('user_id' in signup);
    assert.equal(signup.user_id, memberId);
    await assert.rejects(mutateStandaloneSiege(ownerId, {
      action: 'withdraw', group_id: groupId, siege_id: siegeId, character_id: characterId,
    }), error => error instanceof MemberRequestError && error.status === 404);
    const siegeRows = await readStandaloneSieges(memberId, groupId);
    const rosterEntry = siegeRows[0].siege_roster[0];
    await mutateStandaloneSiege(ownerId, {
      action: 'update_roster_status', group_id: groupId, roster_id: rosterEntry.id, status: 'confirmed',
    });
    await mutateStandaloneSiege(ownerId, {
      action: 'update_roster_status', group_id: groupId, roster_id: rosterEntry.id, status: 'checked_in',
    });
    const updated = await readStandaloneSieges(memberId, groupId);
    assert.equal(updated[0].siege_roster[0].status, 'checked_in');
    assert.ok(updated[0].siege_roster[0].confirmed_at);
    assert.ok(updated[0].siege_roster[0].checked_in_at);

    await database.group_permission_overrides.upsert({
      where: { group_id_role: { group_id: groupId, role: 'member' } },
      create: { group_id: groupId, role: 'member', siege_create_event: false, siege_edit_rosters: false },
      update: { siege_create_event: false, siege_edit_rosters: false },
    });
    await assert.rejects(mutateStandaloneSiege(memberId, {
      action: 'update_siege', group_id: groupId, siege_id: siegeId, changes: { title: 'Denied update' },
    }), error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneSiege(ownerId, {
      action: 'update_roster_status', group_id: groupId, roster_id: rosterEntry.id, status: 'no_show',
    }), error => error instanceof MemberRequestError && error.status === 403);
    await database.group_permission_overrides.deleteMany({ where: { group_id: groupId, role: 'member' } });

    await mutateStandaloneSiege(memberId, {
      action: 'withdraw', group_id: groupId, siege_id: siegeId, character_id: characterId,
    });
    assert.equal((await readStandaloneSieges(memberId, groupId))[0].siege_roster.length, 0);
    await assert.rejects(mutateStandaloneSiege(ownerId, {
      action: 'update_siege', group_id: groupId, siege_id: siegeId, changes: { max_participants: 251 },
    }), error => error instanceof MemberRequestError && error.status === 400);
  } finally {
    if (siegeId) await database.siege_events.deleteMany({ where: { id: siegeId } });
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [ownerId, memberId, trialId] } } });
  }
});
