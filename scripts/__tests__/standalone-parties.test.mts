import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneParty, readStandaloneParties } from '../../src/server/groups/party-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone parties enforce signed ownership, permissions and same-group roster scope', { skip: !connectionString }, async () => {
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
  const strangerId = randomUUID();
  const characterId = randomUUID();
  const otherCharacterId = randomUUID();
  let partyId: string | undefined;
  const partyFields = {
    name: 'Local party', description: 'PostgreSQL fixture', tanks_needed: 1,
    clerics_needed: 2, bards_needed: 1, ranged_dps_needed: 2, melee_dps_needed: 2,
  };
  try {
    await database.public_users.createMany({ data: [ownerId, strangerId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Party fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `party-${groupId}`, name: 'Party test group' },
      { id: otherGroupId, slug: `other-${otherGroupId}`, name: 'Other party group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: ownerId, role: 'member' },
      { group_id: groupId, user_id: strangerId, role: 'trial' },
    ] });
    await database.members.createMany({ data: [
      { id: characterId, group_id: groupId, user_id: ownerId, name: 'In-scope', game_slug: 'aoc' },
      { id: otherCharacterId, group_id: otherGroupId, user_id: ownerId, name: 'Out-of-scope', game_slug: 'aoc' },
    ] });

    await assert.rejects(readStandaloneParties(strangerId, groupId), error =>
      error instanceof MemberRequestError && error.status === 403);
    const created = await mutateStandaloneParty(ownerId, {
      action: 'create_party', group_id: groupId, created_by: strangerId, party: partyFields,
    });
    if (!created || typeof created !== 'object' || !('party' in created)) throw new Error('Party creation returned invalid result');
    assert.ok(created.party);
    partyId = created.party.id;
    assert.equal(created.party.created_by, ownerId);
    assert.equal((await readStandaloneParties(ownerId, groupId)).length, 1);
    await assert.rejects(mutateStandaloneParty(strangerId, {
      action: 'update_party', group_id: groupId, party_id: partyId, changes: { name: 'Forged change' },
    }), error => error instanceof MemberRequestError && error.status === 403);

    await assert.rejects(mutateStandaloneParty(ownerId, {
      action: 'assign_character', group_id: groupId, party_id: partyId,
      character_id: otherCharacterId, role: 'tank',
    }), error => error instanceof MemberRequestError && error.status === 404);
    const assignment = await mutateStandaloneParty(ownerId, {
      action: 'assign_character', group_id: groupId, party_id: partyId,
      character_id: characterId, role: 'tank',
    });
    assert.ok('role' in assignment);
    assert.equal(assignment.role, 'tank');
    await mutateStandaloneParty(ownerId, {
      action: 'toggle_confirmed', group_id: groupId, party_id: partyId, character_id: characterId, confirmed: true,
    });
    await mutateStandaloneParty(ownerId, {
      action: 'update_roster_role', group_id: groupId, party_id: partyId, character_id: characterId, role: 'bard',
    });
    let rows = await readStandaloneParties(ownerId, groupId);
    assert.equal(rows[0].party_roster[0].role, 'bard');
    assert.equal(rows[0].party_roster[0].is_confirmed, true);

    await database.group_permission_overrides.upsert({
      where: { group_id_role: { group_id: groupId, role: 'member' } },
      create: { group_id: groupId, role: 'member', parties_edit_own: false, parties_delete_own: false },
      update: { parties_edit_own: false, parties_delete_own: false },
    });
    await assert.rejects(mutateStandaloneParty(ownerId, {
      action: 'update_party', group_id: groupId, party_id: partyId, changes: { name: 'Denied update' },
    }), error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneParty(ownerId, {
      action: 'delete_party', group_id: groupId, party_id: partyId,
    }), error => error instanceof MemberRequestError && error.status === 403);
    await database.group_permission_overrides.deleteMany({ where: { group_id: groupId, role: 'member' } });

    await mutateStandaloneParty(ownerId, {
      action: 'remove_character', group_id: groupId, party_id: partyId, character_id: characterId,
    });
    rows = await readStandaloneParties(ownerId, groupId);
    assert.equal(rows[0].party_roster.length, 0);
    await mutateStandaloneParty(ownerId, { action: 'delete_party', group_id: groupId, party_id: partyId });
    partyId = undefined;
    assert.equal((await readStandaloneParties(ownerId, groupId)).length, 0);

    await assert.rejects(mutateStandaloneParty(ownerId, {
      action: 'create_party', group_id: groupId,
      party: { ...partyFields, tanks_needed: 41 },
    }), error => error instanceof MemberRequestError && error.status === 400);
  } finally {
    if (partyId) await database.parties.deleteMany({ where: { id: partyId } });
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [ownerId, strangerId] } } });
  }
});
