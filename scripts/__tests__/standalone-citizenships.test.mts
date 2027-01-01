import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneCitizenship, readStandaloneCitizenships } from '../../src/server/groups/citizenship-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
function resultRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object result');
  return value as Record<string, unknown>;
}

test('standalone citizenships enforce group reads and owner/officer mutations', { skip: !connectionString }, async () => {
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
  try {
    await database.public_users.createMany({ data: [ownerId, officerId, outsiderId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Citizenship fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `citizenship-${groupId}`, name: 'Citizenship test group' },
      { id: otherGroupId, slug: `other-${otherGroupId}`, name: 'Other citizenship group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: ownerId, role: 'member' },
      { group_id: groupId, user_id: officerId, role: 'officer' },
    ] });
    await database.members.createMany({ data: [
      { id: characterId, group_id: groupId, user_id: ownerId, name: 'Owned character', game_slug: 'aoc' },
      { id: otherCharacterId, group_id: groupId, user_id: outsiderId, name: 'Other character', game_slug: 'aoc' },
    ] });

    await assert.rejects(readStandaloneCitizenships(outsiderId, groupId),
      error => error instanceof MemberRequestError && error.status === 403);
    const saved = resultRecord(await mutateStandaloneCitizenship(ownerId, {
      action: 'set_citizenship', group_id: groupId, character_id: characterId,
      citizenship: {
        node_name: 'Miraleth', node_type: 'scientific', node_stage: 4, region: 'Riverlands',
        is_mayor: true, is_council_member: false,
      },
    }));
    assert.equal(saved.character_id, characterId);
    assert.equal(saved.is_mayor, true);
    const rows = await readStandaloneCitizenships(ownerId, groupId);
    assert.equal(rows.citizenships.length, 1);
    assert.equal(rows.citizenships[0].node_name, 'Miraleth');

    await assert.rejects(mutateStandaloneCitizenship(ownerId, {
      action: 'set_citizenship', group_id: otherGroupId, character_id: characterId,
      citizenship: { node_name: 'Forged', node_type: 'divine', node_stage: 1 },
    }), error => error instanceof MemberRequestError && error.status === 404);
    await assert.rejects(mutateStandaloneCitizenship(ownerId, {
      action: 'set_citizenship', group_id: groupId, character_id: otherCharacterId,
      citizenship: { node_name: 'Forged', node_type: 'divine', node_stage: 1 },
    }), error => error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(mutateStandaloneCitizenship(ownerId, {
      action: 'set_citizenship', group_id: groupId, character_id: characterId,
      citizenship: { node_name: 'Forged', node_type: 'invalid', node_stage: 7 },
    }), error => error instanceof MemberRequestError && error.status === 400);

    const officerUpdate = resultRecord(await mutateStandaloneCitizenship(officerId, {
      action: 'set_citizenship', group_id: groupId, character_id: otherCharacterId,
      citizenship: { node_name: 'Winstead', node_type: 'economic', node_stage: 3 },
    }));
    assert.equal(officerUpdate.character_id, otherCharacterId);
    await mutateStandaloneCitizenship(officerId, {
      action: 'remove_citizenship', group_id: groupId, character_id: otherCharacterId,
    });
    await mutateStandaloneCitizenship(ownerId, {
      action: 'remove_citizenship', group_id: groupId, character_id: characterId,
    });
    assert.equal((await readStandaloneCitizenships(ownerId, groupId)).citizenships.length, 0);
  } finally {
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [ownerId, officerId, outsiderId] } } });
  }
});
