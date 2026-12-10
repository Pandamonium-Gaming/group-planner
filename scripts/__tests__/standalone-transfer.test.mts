import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { validateCharacterTransfer } from '../../src/lib/characterTransfer.ts';
import { exportStandaloneCharacterTransfer, importStandaloneCharacterTransfer } from '../../src/server/groups/character-transfer-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone character transfer is signed, previewed, stale-safe and atomic', { skip: !connectionString }, async t => {
  if (!connectionString) throw new Error('Standalone test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.ok(['/group_planner_rehearsal_validation', '/group_planner_skills_reconcile_20261201'].includes(url.pathname));
  if (url.pathname === '/group_planner_skills_reconcile_20261201') assert.equal(url.port, '55439');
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
  const characterId = randomUUID();
  const adminDiscordId = adminId.replace(/\D/g, '').padEnd(20, '1').slice(0, 20);
  const officerDiscordId = officerId.replace(/\D/g, '').padEnd(20, '2').slice(0, 20);
  const rawDocument = {
    format: 'group-planner-characters', version: 1, game_slug: 'aoc', exported_at: new Date().toISOString(),
    characters: [{ id: characterId, owner: { discord_id: adminDiscordId, label: 'Transfer owner' },
      data: { name: 'Imported character', level: 20, is_main: false, primary_archetype: 'fighter' },
      professions: [{ profession: 'mining', rank: 4, artisan_level: 50, quality_score: 123 }], ships: [] }],
  };
  const document = validateCharacterTransfer(rawDocument, 'aoc');
  try {
    await database.public_users.createMany({ data: [
      { id: adminId, discord_id: adminDiscordId, display_name: 'Transfer admin' },
      { id: officerId, discord_id: officerDiscordId, display_name: 'Transfer officer' },
    ] });
    await database.groups.create({ data: { id: groupId, slug: `transfer-${groupId}`, name: 'Local transfer', created_by: adminId } });
    await database.group_games.create({ data: { group_id: groupId, game_slug: 'aoc' } });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: adminId, role: 'admin' },
      { group_id: groupId, user_id: officerId, role: 'officer' },
    ] });
    await database.members.create({ data: { group_id: groupId, game_slug: 'aoc', name: 'Existing character', level: 1 } });

    await t.test('exports a complete game roster and restricts transfer to admins', async () => {
      const exported = await exportStandaloneCharacterTransfer(adminId, groupId, 'aoc');
      assert.equal(exported.characters.length, 1);
      assert.equal(exported.characters[0].data.name, 'Existing character');
      await assert.rejects(exportStandaloneCharacterTransfer(officerId, groupId, 'aoc'),
        (error: unknown) => error instanceof MemberRequestError && error.status === 403);
    });

    await t.test('preview writes nothing and apply maps owners and replaces child records', async () => {
      const preview = await importStandaloneCharacterTransfer(adminId, groupId, 'aoc', document, false, null);
      assert.equal(preview.create_count, 1);
      assert.equal(await database.members.count({ where: { id: characterId } }), 0);
      await importStandaloneCharacterTransfer(adminId, groupId, 'aoc', document, true, preview.token);
      const imported = await database.members.findUniqueOrThrow({ where: { id: characterId }, include: { member_professions: true } });
      assert.equal(imported.user_id, adminId);
      assert.equal(imported.discord_id, adminDiscordId);
      assert.equal(imported.member_professions[0].quality_score, 123);
      assert.equal((await database.members.count({ where: { group_id: groupId, game_slug: 'aoc' } })), 2);
    });

    await t.test('stale preview, wrong game, archived game and malformed scope cannot mutate data', async () => {
      const preview = await importStandaloneCharacterTransfer(adminId, groupId, 'aoc', document, false, null);
      await database.members.update({ where: { id: characterId }, data: { name: 'Changed after preview' } });
      await assert.rejects(importStandaloneCharacterTransfer(adminId, groupId, 'aoc', document, true, preview.token),
        (error: unknown) => error instanceof MemberRequestError && error.status === 409);
      await database.group_games.update({ where: { group_id_game_slug: { group_id: groupId, game_slug: 'aoc' } }, data: { archived: true } });
      await assert.rejects(importStandaloneCharacterTransfer(adminId, groupId, 'aoc', document, false, null),
        (error: unknown) => error instanceof MemberRequestError && error.status === 409);
      assert.equal((await database.members.findUniqueOrThrow({ where: { id: characterId } })).name, 'Changed after preview');
      await database.group_games.update({ where: { group_id_game_slug: { group_id: groupId, game_slug: 'aoc' } }, data: { archived: false } });
      await assert.rejects(exportStandaloneCharacterTransfer(adminId, groupId, 'invalid'), MemberRequestError);
    });

    await t.test('WoW skills round-trip and omitted fields preserve existing skills', async () => {
      const wowId = randomUUID();
      const skills = [{ name: 'Fishing', category: 'secondary', rank: 'expert', current: 175, max: 225 }];
      await database.group_games.create({ data: { group_id: groupId, game_slug: 'wowforever' } });
      await database.members.create({ data: {
        id: wowId, group_id: groupId, game_slug: 'wowforever', user_id: adminId,
        name: 'WoW transfer', wow_race: 'Human', wow_class: 'mage', wow_main_spec: 'Fire',
        wow_faction: 'Alliance', wow_skills: skills,
      } });
      const exported = await exportStandaloneCharacterTransfer(adminId, groupId, 'wowforever');
      assert.deepEqual(exported.characters[0].data.wow_skills, skills);
      const { wow_skills: omitted, ...olderData } = exported.characters[0].data;
      assert.deepEqual(omitted, skills);
      const older = validateCharacterTransfer({
        ...exported, characters: [{ ...exported.characters[0], data: olderData }],
      }, 'wowforever');
      const preview = await importStandaloneCharacterTransfer(adminId, groupId, 'wowforever', older, false, null);
      await importStandaloneCharacterTransfer(adminId, groupId, 'wowforever', older, true, preview.token);
      assert.deepEqual((await database.members.findUniqueOrThrow({ where: { id: wowId } })).wow_skills, skills);
      const clear = validateCharacterTransfer({
        ...exported, characters: [{ ...exported.characters[0], data: { ...olderData, wow_skills: [] } }],
      }, 'wowforever');
      const clearPreview = await importStandaloneCharacterTransfer(adminId, groupId, 'wowforever', clear, false, null);
      await importStandaloneCharacterTransfer(adminId, groupId, 'wowforever', clear, true, clearPreview.token);
      assert.deepEqual((await database.members.findUniqueOrThrow({ where: { id: wowId } })).wow_skills, []);
    });
  } finally {
    await database.groups.deleteMany({ where: { id: groupId } });
    await database.public_users.deleteMany({ where: { id: { in: [adminId, officerId] } } });
  }
});
