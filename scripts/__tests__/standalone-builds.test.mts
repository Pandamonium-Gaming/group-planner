import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';
import { mutateStandaloneBuild, readStandaloneBuilds } from '../../src/server/groups/build-service.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;

test('standalone builds preserve visibility, ownership and atomic interactions without Supabase', { skip: !connectionString }, async t => {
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
  const users = Object.fromEntries(['owner', 'member', 'officer', 'admin', 'trial', 'pending', 'outsider'].map(role => [role, randomUUID()]));
  const userIds = Object.values(users);
  const mutate = (actor: string, action: string, data: Record<string, unknown> = {}) =>
    mutateStandaloneBuild(users[actor], { action, ...data });
  const denied = (operation: Promise<unknown>, status = 403) =>
    assert.rejects(operation, (error: unknown) => error instanceof MemberRequestError && error.status === status);
  const create = async (visibility: string, data: Record<string, unknown> = {}) => {
    const result = await mutate('owner', 'create', { group_id: groupId,
      data: { name: `Fixture ${visibility}`, primary_archetype: 'fighter', visibility, ...data } });
    assert.ok('build' in result && result.build);
    return result.build;
  };
  try {
    await database.public_users.createMany({ data: userIds.map(id => ({ id, discord_id: `fixture-${id}`, display_name: 'Local builder' })) });
    await database.groups.createMany({ data: [groupId, otherGroup].map(id => ({
      id, slug: `builds-${id}`, name: 'Local builds', created_by: users.owner,
    })) });
    await database.group_members.createMany({ data: Object.entries(users).filter(([role]) => role !== 'outsider')
      .map(([role, id]) => ({ group_id: groupId, user_id: id, role: role === 'owner' ? 'member' : role })) });
    const publicBuild = await create('public');
    const privateBuild = await create('private');
    const guildBuild = await create('guild');
    const visibleIds = async (actor: string | null, group: string | null = groupId) => {
      const result = await readStandaloneBuilds(actor ? users[actor] : null, group, null);
      assert.ok(result.builds);
      return result.builds.map(build => build.id);
    };

    await t.test('public, private and guild reads enforce the original membership policy', async () => {
      assert.ok((await visibleIds(null)).includes(publicBuild.id));
      const anonymous = await readStandaloneBuilds(null, null, null);
      assert.ok(anonymous.builds?.every(build => !build.is_liked));
      for (const actor of [null, 'outsider', 'trial', 'pending']) {
        const ids = await visibleIds(actor);
        assert.ok(!ids.includes(privateBuild.id));
        assert.ok(!ids.includes(guildBuild.id));
      }
      for (const actor of ['member', 'officer', 'admin']) assert.ok((await visibleIds(actor)).includes(guildBuild.id));
      assert.ok(!(await visibleIds('member', otherGroup)).includes(guildBuild.id));
      assert.ok((await visibleIds('owner', null)).includes(privateBuild.id));
      const result = await readStandaloneBuilds(users.owner, groupId, null);
      assert.ok(result.builds);
      const row = result.builds.find(build => build.id === guildBuild.id);
      assert.equal(row?.group_id, groupId);
      assert.deepEqual(row?.creator, { display_name: 'Local builder' });
      assert.equal(row?.is_liked, false);
    });

    await t.test('mutations reject forged ownership, invalid fields, unapproved groups and non-owner edits', async () => {
      const count = await database.builds.count({ where: { created_by: users.owner } });
      for (const data of [
        { created_by: users.admin }, { group_id: otherGroup }, { likes_count: 100 }, { name: '' },
        { primary_archetype: 'x'.repeat(51) }, { visibility: 'unknown' }, { skills: {} },
        { augments: [null] }, { equipment: [] }, { stats: null }, { tags: [123] },
        { stats: { oversized: 'x'.repeat(100001) } },
      ]) await denied(create('public', data), 400);
      assert.equal(await database.builds.count({ where: { created_by: users.owner } }), count);
      for (const actor of ['outsider', 'pending']) {
        await denied(mutate(actor, 'create', { group_id: groupId, data: { name: 'Denied', primary_archetype: 'mage' } }));
      }
      await denied(mutate('owner', 'create', { group_id: otherGroup, data: { name: 'Denied', primary_archetype: 'mage' } }));
      await denied(mutate('owner', 'create', { group_id: null, data: { name: 'Denied', primary_archetype: 'mage', visibility: 'guild' } }), 400);
      await denied(mutate('trial', 'create', { group_id: groupId, data: { name: 'Denied', primary_archetype: 'mage', visibility: 'guild' } }));
      for (const visibility of ['private', 'public']) {
        const trialBuild = await mutate('trial', 'create', { group_id: groupId, data: { name: 'Trial build', primary_archetype: 'mage', visibility } });
        assert.ok('build' in trialBuild && trialBuild.build);
        await denied(mutate('trial', 'update', { id: trialBuild.build.id, data: { visibility: 'guild' } }));
        await mutate('trial', 'update', { id: trialBuild.build.id, data: { name: 'Trial edit' } });
      }
      await denied(mutate('member', 'update', { id: publicBuild.id, data: { name: 'Not mine' } }));
      await denied(mutate('admin', 'delete', { id: publicBuild.id }));
      await denied(mutate('member', 'delete', { id: privateBuild.id }), 404);
      await denied(mutate('owner', 'update', { id: privateBuild.id, data: {} }), 400);
      await denied(mutate('owner', 'update', { id: privateBuild.id, data: { created_by: users.admin } }), 400);
      await denied(mutate('owner', 'unknown'), 400);
      await denied(mutate('owner', 'delete', { id: 'invalid' }), 400);
      await mutate('owner', 'update', { id: privateBuild.id, data: {
        name: 'Edited locally', skills: [{ id: 'skill', level: 2 }], augments: [{ id: 'augment' }],
        equipment: { head: 'helm' }, stats: { strength: 10 }, tags: ['tank'],
      } });
      const edited = await database.builds.findUniqueOrThrow({ where: { id: privateBuild.id } });
      assert.equal(edited.name, 'Edited locally');
      assert.deepEqual(edited.stats, { strength: 10 });
      const personal = await mutate('outsider', 'create', { group_id: null, data: { name: 'Personal', primary_archetype: 'mage' } });
      assert.ok('build' in personal && personal.build);
      await denied(mutate('outsider', 'update', { id: personal.build.id, data: { visibility: 'guild' } }), 400);
    });

    await t.test('comments and every interaction require source visibility, with same-build parent validation', async () => {
      for (const actor of ['outsider', 'trial', 'pending']) {
        await denied(readStandaloneBuilds(users[actor], null, guildBuild.id), 404);
        for (const action of ['copy', 'like', 'unlike']) await denied(mutate(actor, action, { id: guildBuild.id, group_id: null }), 404);
        await denied(mutate(actor, 'add_comment', { build_id: guildBuild.id, content: 'Hidden' }), 404);
      }
      await denied(readStandaloneBuilds(null, null, privateBuild.id), 404);
      await denied(mutate('member', 'copy', { id: privateBuild.id, group_id: groupId }), 404);
      const publicComments = await readStandaloneBuilds(null, null, publicBuild.id);
      assert.deepEqual(publicComments.comments, []);
      await mutate('member', 'add_comment', { build_id: guildBuild.id, content: 'Local comment', user_id: users.owner });
      const parent = await database.build_comments.findFirstOrThrow({ where: { build_id: guildBuild.id } });
      assert.equal(parent.user_id, users.member);
      await mutate('owner', 'add_comment', { build_id: guildBuild.id, content: 'Reply', parent_id: parent.id });
      await denied(mutate('member', 'add_comment', { build_id: publicBuild.id, content: 'Wrong parent', parent_id: parent.id }), 400);
      await denied(mutate('member', 'add_comment', { build_id: publicBuild.id, content: '   ' }), 400);
      await denied(mutate('member', 'add_comment', { build_id: publicBuild.id, content: 'x'.repeat(10001) }), 400);
      const comments = await readStandaloneBuilds(users.member, null, guildBuild.id);
      assert.ok(comments.comments);
      assert.equal(comments.comments.length, 2);
      assert.deepEqual(comments.comments[0].user, { display_name: 'Local builder' });
      assert.equal(comments.comments[1].parent_id, parent.id);
    });

    await t.test('likes are idempotent and concurrent counts match actual rows', async () => {
      await Promise.all(Array.from({ length: 5 }, () => mutate('member', 'like', { id: publicBuild.id })));
      assert.equal((await database.builds.findUniqueOrThrow({ where: { id: publicBuild.id } })).likes_count, 1);
      await Promise.all(['owner', 'officer', 'admin', 'outsider'].map(actor => mutate(actor, 'like', { id: publicBuild.id })));
      assert.equal((await database.builds.findUniqueOrThrow({ where: { id: publicBuild.id } })).likes_count, 5);
      const result = await readStandaloneBuilds(users.member, null, null);
      assert.ok(result.builds);
      assert.equal(result.builds.find(build => build.id === publicBuild.id)?.is_liked, true);
      await Promise.all(Array.from({ length: 5 }, () => mutate('member', 'unlike', { id: publicBuild.id })));
      assert.equal((await database.builds.findUniqueOrThrow({ where: { id: publicBuild.id } })).likes_count, 4);
      assert.equal(await database.build_likes.count({ where: { build_id: publicBuild.id } }), 4);
    });

    await t.test('copies are private, scoped to approved destinations and counted atomically', async () => {
      await denied(mutate('outsider', 'copy', { id: publicBuild.id, group_id: groupId }));
      await mutate('owner', 'update', { id: publicBuild.id, data: { name: 'x'.repeat(100), stats: { strength: 42 } } });
      const results = await Promise.all(Array.from({ length: 4 }, () => mutate('member', 'copy', { id: publicBuild.id, group_id: groupId })));
      for (const result of results) {
        assert.ok('build' in result && result.build);
        assert.equal(result.build.visibility, 'private');
        assert.equal(result.build.created_by, users.member);
        assert.equal(result.build.name.length, 100);
        assert.deepEqual(result.build.stats, { strength: 42 });
        assert.equal(result.build.likes_count, 0);
      }
      assert.equal((await database.builds.findUniqueOrThrow({ where: { id: publicBuild.id } })).copies_count, 4);
      const trialCopy = await mutate('trial', 'copy', { id: publicBuild.id, group_id: groupId });
      assert.ok('build' in trialCopy && trialCopy.build);
      assert.equal(trialCopy.build.visibility, 'private');
      assert.equal(trialCopy.build.created_by, users.trial);
      assert.equal((await database.builds.findUniqueOrThrow({ where: { id: publicBuild.id } })).copies_count, 5);
    });

    await t.test('SQL failures roll back interactions and deletion cascades likes and replies', async () => {
      const constraint = `fixture_build_${groupId.replaceAll('-', '')}`;
      await database.$executeRawUnsafe(`ALTER TABLE public.builds ADD CONSTRAINT "${constraint}" CHECK (id <> '${guildBuild.id}'::uuid OR (likes_count = 0 AND copies_count = 0)) NOT VALID`);
      try {
        await assert.rejects(mutate('member', 'like', { id: guildBuild.id }));
        assert.equal(await database.build_likes.count({ where: { build_id: guildBuild.id } }), 0);
        assert.equal((await database.builds.findUniqueOrThrow({ where: { id: guildBuild.id } })).likes_count, 0);
        const before = await database.builds.count({ where: { created_by: users.member } });
        await assert.rejects(mutate('member', 'copy', { id: guildBuild.id, group_id: groupId }));
        assert.equal(await database.builds.count({ where: { created_by: users.member } }), before);
        assert.equal((await database.builds.findUniqueOrThrow({ where: { id: guildBuild.id } })).copies_count, 0);
      } finally { await database.$executeRawUnsafe(`ALTER TABLE public.builds DROP CONSTRAINT "${constraint}"`); }
      await mutate('owner', 'delete', { id: guildBuild.id });
      assert.equal(await database.build_comments.count({ where: { build_id: guildBuild.id } }), 0);
      await mutate('owner', 'delete', { id: publicBuild.id });
      assert.equal(await database.build_likes.count({ where: { build_id: publicBuild.id } }), 0);
      await denied(mutate('owner', 'delete', { id: publicBuild.id }), 404);
    });
  } finally {
    try {
      await database.builds.deleteMany({ where: { created_by: { in: userIds } } });
      await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroup] } } });
      await database.public_users.deleteMany({ where: { id: { in: userIds } } });
      await database.admin_discord_notifications.deleteMany({ where: { OR: [
        { group_id: { in: [groupId, otherGroup] } }, { subject_id: { in: userIds } },
      ] } });
    } finally { await database.$disconnect(); }
  }
});
