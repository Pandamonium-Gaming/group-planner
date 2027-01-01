import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';
import { readStandalonePublicGroup, submitStandaloneRecruitmentApplication } from '../../src/server/groups/public-service.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('standalone public group profiles and recruitment applications use local PostgreSQL safely', { skip: !connectionString }, async t => {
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

  const db = getPrisma();
  const groupId = randomUUID();
  const privateGroupId = randomUUID();
  const application = {
    group_id: groupId,
    game_slug: 'wowforever',
    discord_username: 'local-recruit',
    character_name: 'Local Hero',
    primary_class: 'Mage',
    experience: 'Experienced',
    availability: 'Evenings',
    message: 'Hello',
  };
  try {
    await db.groups.createMany({ data: [
      { id: groupId, slug: `public-${groupId}`, name: 'Public fixture', is_public: true, recruitment_open: true },
      { id: privateGroupId, slug: `private-${privateGroupId}`, name: 'Private fixture', is_public: false, recruitment_open: true },
    ] });
    await db.group_members.create({ data: { group_id: groupId, role: 'member' } });
    await db.members.create({ data: { group_id: groupId, game_slug: 'wowforever', name: 'Local character' } });
    await db.group_games.create({ data: { group_id: groupId, game_slug: 'wowforever', archived: false } });
    await db.events.create({ data: {
      group_id: groupId, title: 'Upcoming', starts_at: new Date(Date.now() + 86400000),
      game_slug: 'wowforever', is_cancelled: false,
    } });
    await db.events.create({ data: {
      group_id: groupId, title: 'Cancelled', starts_at: new Date(Date.now() + 86400000),
      game_slug: 'wowforever', is_cancelled: true,
    } });

    await t.test('public summaries expose counts and configured games without private data', async () => {
      const result = await readStandalonePublicGroup(`public-${groupId}`);
      assert.equal(result.clan.id, groupId);
      assert.equal(result.memberCount, 1);
      assert.equal(result.characterCount, 1);
      assert.equal(result.upcomingEvents, 1);
      assert.deepEqual(result.groupGames, [{ game_slug: 'wowforever', archived: false }]);
      assert.equal('group_webhook_url' in result.clan, false);
      await assert.rejects(readStandalonePublicGroup(`private-${privateGroupId}`),
        error => error instanceof MemberRequestError && error.status === 403);
    });

    await t.test('applications are saved anonymously only for public open enabled games', async () => {
      assert.deepEqual(await submitStandaloneRecruitmentApplication(application), { success: true });
      const saved = await db.recruitment_applications.findFirstOrThrow({ where: { group_id: groupId } });
      assert.equal(saved.user_id, null);
      assert.equal(saved.game_slug, 'wowforever');
      assert.equal(saved.discord_username, 'local-recruit');

      await assert.rejects(submitStandaloneRecruitmentApplication({ ...application, game_slug: 'aoc' }),
        error => error instanceof MemberRequestError && error.status === 409);
      await assert.rejects(submitStandaloneRecruitmentApplication({ ...application, group_id: privateGroupId }),
        error => error instanceof MemberRequestError && error.status === 403);
      await db.groups.update({ where: { id: groupId }, data: { recruitment_open: false } });
      await assert.rejects(submitStandaloneRecruitmentApplication(application),
        error => error instanceof MemberRequestError && error.status === 409);
      assert.equal(await db.recruitment_applications.count({ where: { group_id: groupId } }), 1);
    });
  } finally {
    await db.groups.deleteMany({ where: { id: { in: [groupId, privateGroupId] } } });
  }
});
