import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { readStandaloneAchievements, syncStandaloneAchievementGroup, syncStandaloneAchievements, updateStandaloneAchievementProgress } from '../../src/server/groups/achievement-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone achievements enforce group roles and calculate/update progress in PostgreSQL', { skip: !connectionString }, async t => {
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
  const adminId = randomUUID();
  const officerId = randomUUID();
  const memberId = randomUUID();
  const trialId = randomUUID();
  const outsiderId = randomUUID();
  const definitionId = randomUUID();
  const professionDefinitionIds = [randomUUID(), randomUUID(), randomUUID()];
  try {
    await database.public_users.createMany({ data: [adminId, officerId, memberId, trialId, outsiderId]
      .map((id, index) => ({ id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
        display_name: `Achievement fixture ${index}` })) });
    await database.groups.create({ data: { id: groupId, slug: `achievements-${groupId}`, name: 'Local achievements', created_by: adminId } });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: adminId, role: 'admin' },
      { group_id: groupId, user_id: officerId, role: 'officer' },
      { group_id: groupId, user_id: memberId, role: 'member' },
      { group_id: groupId, user_id: trialId, role: 'trial' },
    ] });
    await database.achievement_definitions.createMany({ data: [
      { id: definitionId, name: `Member count ${definitionId}`, description: 'Count local members',
        category: 'guild', requirement_type: 'member_count', requirement_value: 3, is_hidden: false, points: 10, sort_order: 0 },
      ...(['grandmaster_count', 'gathering_journeyman_all', 'gathering_grandmaster_all'] as const).map((requirement_type, index) => ({
        id: professionDefinitionIds[index], name: `${requirement_type} ${definitionId}`, description: 'Check relational profession ranks',
        category: 'guild' as const, requirement_type, requirement_value: 1, is_hidden: false, points: 10, sort_order: index + 1,
      })),
    ] });
    await database.members.createMany({ data: [
      { group_id: groupId, name: 'Achievement profession member', preferred_role: [] },
      { group_id: groupId, name: 'Achievement grandmaster member', preferred_role: [] },
    ] });
    const professionMembers = await database.members.findMany({ where: { group_id: groupId }, select: { id: true }, orderBy: { name: 'asc' } });
    const professionIds = ['mining', 'lumberjacking', 'herbalism', 'fishing', 'hunting'];
    await database.member_professions.createMany({ data: [
      ...professionIds.map(profession => ({ member_id: professionMembers[0].id, profession, rank: 2 })),
      { member_id: professionMembers[1].id, profession: 'mining', rank: 4 },
      { member_id: professionMembers[1].id, profession: 'lumberjacking', rank: 4 },
    ] });

    await t.test('approved Member can read merged definitions while Trial and non-members cannot', async () => {
      const read = await readStandaloneAchievements(memberId, groupId);
      assert.equal(read.achievements.length, 4);
      assert.equal(read.achievements[0].current_value, 0);
      assert.equal(read.achievements[0].definition.id, definitionId);
      for (const actor of [trialId, outsiderId]) {
        await assert.rejects(readStandaloneAchievements(actor, groupId),
          (error: unknown) => error instanceof MemberRequestError && error.status === 403);
      }
    });

    await t.test('only Admins and Officers can sync derived progress; sync counts memberships and is idempotent', async () => {
      await assert.rejects(syncStandaloneAchievements(memberId, groupId),
        (error: unknown) => error instanceof MemberRequestError && error.status === 403);
      const first = await syncStandaloneAchievements(officerId, groupId);
      assert.equal(first.updated, 4);
      const progress = new Map(first.achievements.map(row => [row.achievement_id, row]));
      assert.equal(progress.get(definitionId)?.current_value, 4);
      assert.equal(progress.get(definitionId)?.is_unlocked, true);
      assert.equal(progress.get(professionDefinitionIds[0])?.current_value, 1);
      assert.equal(progress.get(professionDefinitionIds[1])?.current_value, 1);
      assert.equal(progress.get(professionDefinitionIds[2])?.current_value, 0);
      const saved = await database.group_achievements.findUniqueOrThrow({
        where: { group_id_achievement_id: { group_id: groupId, achievement_id: definitionId } },
      });
      assert.equal(saved.current_value, 4);
      assert.equal(saved.first_contributor_id, null);
      assert.equal(await syncStandaloneAchievementGroup(groupId), 4);
      await syncStandaloneAchievements(adminId, groupId);
      assert.equal(await database.group_achievements.count({ where: { group_id: groupId } }), 4);
    });

    await t.test('manual progress is bounded, signed and records its actual contributor', async () => {
      await assert.rejects(updateStandaloneAchievementProgress(memberId, groupId, definitionId, 5),
        (error: unknown) => error instanceof MemberRequestError && error.status === 403);
      for (const value of [-1, 1.5, '5', 2147483648]) {
        await assert.rejects(updateStandaloneAchievementProgress(adminId, groupId, definitionId, value),
          (error: unknown) => error instanceof MemberRequestError && error.status === 400);
      }
      await updateStandaloneAchievementProgress(officerId, groupId, definitionId, 2);
      const saved = await database.group_achievements.findUniqueOrThrow({
        where: { group_id_achievement_id: { group_id: groupId, achievement_id: definitionId } },
      });
      assert.equal(saved.current_value, 2);
      assert.equal(saved.is_unlocked, false);
      assert.equal(saved.first_contributor_id, null);
      await updateStandaloneAchievementProgress(adminId, groupId, definitionId, 3);
      assert.equal((await database.group_achievements.findUniqueOrThrow({
        where: { group_id_achievement_id: { group_id: groupId, achievement_id: definitionId } },
      })).first_contributor_id, adminId);
    });
  } finally {
    await database.groups.deleteMany({ where: { id: groupId } });
    await database.achievement_definitions.deleteMany({ where: { id: { in: [definitionId, ...professionDefinitionIds] } } });
    await database.public_users.deleteMany({ where: { id: { in: [adminId, officerId, memberId, trialId, outsiderId] } } });
  }
});
