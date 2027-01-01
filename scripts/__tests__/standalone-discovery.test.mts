import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { listStandaloneUserGroups } from '../../src/server/groups/group-repository.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone user group listing returns only groups with approved memberships', { skip: !connectionString }, async () => {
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
  const userId = randomUUID();
  const groupIds = [randomUUID(), randomUUID(), randomUUID()];
  try {
    await database.public_users.create({ data: {
      id: userId, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, '1').slice(0, 20),
      display_name: 'Group discovery fixture',
    } });
    await database.groups.createMany({ data: groupIds.map((id, index) => ({
      id, slug: `gd-${id}`, name: `Discovery ${index}`, group_icon_url: `https://example.test/${index}.png`,
    })) });
    await database.group_members.createMany({ data: [
      { group_id: groupIds[0], user_id: userId, role: 'admin', is_creator: true },
      { group_id: groupIds[1], user_id: userId, role: 'member', is_creator: false },
      { group_id: groupIds[2], user_id: userId, role: 'pending', is_creator: false },
    ] });

    const groups = await listStandaloneUserGroups(userId);
    assert.equal(groups.length, 2);
    assert.deepEqual(groups.map(group => group.role).sort(), ['admin', 'member']);
    assert.equal(groups.some(group => group.id === groupIds[2]), false);
    assert.equal(groups.find(group => group.id === groupIds[0])?.isCreator, true);
    assert.equal(groups.find(group => group.id === groupIds[1])?.group_icon_url, 'https://example.test/1.png');
  } finally {
    await database.groups.deleteMany({ where: { id: { in: groupIds } } });
    await database.public_users.deleteMany({ where: { id: userId } });
  }
});
