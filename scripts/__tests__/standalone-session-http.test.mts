import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from 'pg';
import { getPrisma } from '../../src/server/data/prisma.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
const origin = process.env.GP_STANDALONE_HTTP_ORIGIN;

test('authenticated HTTP writes enforce ownership and persist WoW skills and bank transactions', {
  skip: !connectionString || !origin,
}, async () => {
  if (!connectionString || !origin) throw new Error('Local HTTP and database fixtures are required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.equal(url.port, '55439');
  assert.equal(url.pathname, '/group_planner_rehearsal_validation');
  assert.equal(url.search, '');
  assert.equal(origin, 'http://127.0.0.1:3019');
  process.env.APP_DATABASE_URL = connectionString;
  process.env.APP_DATA_BACKEND = 'postgres';
  const database = getPrisma();
  const authDb = new Client({ connectionString });
  const groupId = randomUUID();
  const users = [randomUUID(), randomUUID()];
  const authUsers = [randomUUID(), randomUUID()];
  const discordIds = users.map(() => BigInt(`0x${randomBytes(8).toString('hex')}`).toString().padStart(20, '0'));
  const tokens = users.map(() => randomUUID());
  const call = (path: string, token?: string, body?: unknown) => fetch(`${origin}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Cookie: `next-auth.session-token=${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  await authDb.connect();
  try {
    await database.public_users.createMany({ data: users.map((id, i) => ({
      id, discord_id: discordIds[i], display_name: 'Local HTTP fixture',
    })) });
    await database.groups.create({ data: { id: groupId, name: 'Local HTTP fixture', slug: `http-${groupId}`, created_by: users[0] } });
    await database.group_members.create({ data: { group_id: groupId, user_id: users[0], role: 'admin', is_creator: true } });
    await database.group_games.create({ data: { group_id: groupId, game_slug: 'wowforever' } });
    for (let i = 0; i < users.length; i++) {
      await authDb.query('INSERT INTO authjs.users (id, name) VALUES ($1, $2)', [authUsers[i], 'Local HTTP fixture']);
      await authDb.query('INSERT INTO authjs.accounts ("userId", type, provider, "providerAccountId") VALUES ($1, $2, $3, $4)',
        [authUsers[i], 'oauth', 'discord', discordIds[i]]);
      await authDb.query('INSERT INTO authjs.sessions ("userId", "sessionToken", expires) VALUES ($1, $2, now() + interval \'1 hour\')',
        [authUsers[i], tokens[i]]);
    }

    assert.equal((await call('/api/groups/mine')).status, 401);
    const session = await call('/api/auth/session', tokens[0]);
    assert.equal(session.status, 200);
    assert.equal((await session.json()).user.id, users[0]);
    const skills = [{ name: 'Cooking', category: 'secondary', rank: 'expert', current: 200, max: 225 }];
    const payload = {
      action: 'create_character', group_id: groupId, game_slug: 'wowforever',
      character: { name: 'Local HTTP character', wow_race: 'Human', wow_class: 'mage',
        wow_main_spec: 'Fire', wow_faction: 'Alliance', wow_skills: skills },
    };
    assert.equal((await call('/api/group/members', tokens[1], payload)).status, 403);
    const created = await call('/api/group/members', tokens[0], payload);
    assert.equal(created.status, 200);
    const character = (await created.json()).character;
    assert.equal(character.user_id, users[0]);
    assert.deepEqual(character.wow_skills, skills);
    assert.equal((await call('/api/group/members', tokens[0], {
      action: 'update_character', group_id: groupId, character_id: character.id, changes: { name: 'Updated local HTTP character' },
    })).status, 200);
    assert.deepEqual((await database.members.findUniqueOrThrow({ where: { id: character.id } })).wow_skills, skills);
    assert.equal((await call('/api/group/bank', tokens[0], {
      action: 'initialize_bank', group_id: groupId, game_slug: 'wowforever',
    })).status, 200);
    assert.equal((await call('/api/group/bank', tokens[1], {
      action: 'adjust_gold', group_id: groupId, game_slug: 'wowforever', amount: 123456,
    })).status, 403);
    assert.equal((await call('/api/group/bank', tokens[0], {
      action: 'adjust_gold', group_id: groupId, game_slug: 'wowforever', amount: 123456,
    })).status, 200);
    const bank = await call(`/api/group/bank?group_id=${groupId}&game_slug=wowforever`, tokens[0]);
    assert.equal(bank.status, 200);
    assert.equal((await bank.json()).bank.gold_balance, 123456);
    const exported = await call(`/api/group/character-transfer?group_id=${groupId}&game_slug=wowforever`, tokens[0]);
    assert.equal(exported.status, 200);
    assert.deepEqual((await exported.json()).characters.find((row: { id: string }) => row.id === character.id).data.wow_skills, skills);
  } finally {
    await database.groups.deleteMany({ where: { id: groupId } });
    await database.public_users.deleteMany({ where: { id: { in: users } } });
    await authDb.query('DELETE FROM authjs.users WHERE id = ANY($1::uuid[])', [authUsers]);
    await authDb.end();
    await database.$disconnect();
  }
});
