import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { Client } from 'pg';
import { getPrisma } from '../src/server/data/prisma.ts';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from '../src/server/groups/icon-service.ts';
import { readTableManifest } from './rehearse-postgres.mts';

const databaseUrl = process.env.APP_DATABASE_URL;
const endpointValue = process.env.S3_ENDPOINT;
const fixturePath = process.env.GP_RECOVERY_FIXTURE_PATH;
if (!databaseUrl || !endpointValue || !fixturePath) throw new Error('Disposable recovery fixture settings are required');
const database = new URL(databaseUrl);
const endpoint = new URL(endpointValue);
if (!['localhost', '127.0.0.1'].includes(database.hostname)
  || database.pathname !== '/group_planner_rehearsal_validation' || database.search || database.hash
  || endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(endpoint.hostname)
  || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || process.env.S3_BUCKET !== 'group-icons') {
  throw new Error('Recovery fixtures require a loopback validation database and local Garage endpoint');
}
process.env.APP_DATA_BACKEND = 'postgres';
const prisma = getPrisma();
const pg = new Client({ connectionString: databaseUrl });
const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

try {
  await pg.connect();
  if (process.argv[2] === 'seed') {
    const userId = randomUUID();
    const groupId = randomUUID();
    const authId = randomUUID();
    const sessionToken = randomUUID();
    await prisma.public_users.create({ data: { id: userId, discord_id: '927000000000000001', display_name: 'Recovery fixture' } });
    await prisma.groups.create({ data: { id: groupId, name: 'Recovery fixture', slug: `recovery-${groupId}`, created_by: userId } });
    await prisma.group_members.create({ data: { group_id: groupId, user_id: userId, role: 'admin', is_creator: true } });
    await pg.query('INSERT INTO authjs.users (id, name) VALUES ($1, $2)', [authId, 'Recovery fixture']);
    await pg.query('INSERT INTO authjs.sessions ("userId", "sessionToken", expires) VALUES ($1, $2, $3)',
      [authId, sessionToken, new Date('2030-01-01T00:00:00Z')]);
    const saved = await putStandaloneGroupIcon(userId, groupId, bytes, 'image/png');
    const version = new URL(saved.url, 'http://localhost').searchParams.get('v');
    if (!version) throw new Error('Fixture icon version is missing');
    const secondGroupId = randomUUID();
    await prisma.groups.create({ data: { id: secondGroupId, name: 'Second recovery fixture',
      slug: `recovery-${secondGroupId}`, created_by: userId } });
    await prisma.group_members.create({ data: { group_id: secondGroupId, user_id: userId, role: 'admin', is_creator: true } });
    await putStandaloneGroupIcon(userId, secondGroupId, bytes, 'image/png');
    await writeFile(fixturePath, JSON.stringify({
      userId, groupId, authId, sessionToken, version, manifest: await readTableManifest(pg),
    }), { flag: 'wx', mode: 0o600 });
    console.log('Synthetic application, Auth.js and icon fixtures created.');
  } else if (process.argv[2] === 'capture') {
    const destination = process.argv[3];
    if (!destination) throw new Error('Current R2 recovery fixture path is required');
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      userId: string; groupId: string; authId: string; sessionToken: string; version: string;
    };
    const group = await prisma.groups.findUniqueOrThrow({
      where: { id: fixture.groupId }, select: { group_icon_url: true },
    });
    const version = new URL(group.group_icon_url ?? '', 'http://localhost').searchParams.get('v');
    if (!version || version === fixture.version) throw new Error('Expected the concurrent fixture icon replacement');
    const icon = await getStandaloneGroupIcon(fixture.groupId, version);
    const replacement = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    assert.deepEqual(icon, { body: replacement, contentType: 'image/png' });
    await writeFile(destination, JSON.stringify({
      ...fixture, version, iconBytes: replacement.toString('base64'), manifest: await readTableManifest(pg),
    }), { flag: 'wx', mode: 0o600 });
    console.log('Captured the post-replacement source fixture for the direct R2 snapshot.');
  } else if (process.argv[2] === 'verify') {
    const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as {
      userId: string; groupId: string; authId: string; sessionToken: string; version: string;
      iconBytes?: string; manifest: Awaited<ReturnType<typeof readTableManifest>>;
    };
    assert.deepEqual(await readTableManifest(pg), fixture.manifest);
    assert.equal((await pg.query('SELECT count(*)::int AS count FROM authjs.users WHERE id = $1', [fixture.authId])).rows[0].count, 1);
    assert.equal((await pg.query('SELECT count(*)::int AS count FROM authjs.sessions WHERE "userId" = $1 AND "sessionToken" = $2',
      [fixture.authId, fixture.sessionToken])).rows[0].count, 1);
    assert.equal((await pg.query("SELECT pg_has_role('fixture_backup_member', 'fixture_backup_reader', 'member') AS member")).rows[0].member, true);
    assert.equal((await pg.query("SELECT has_table_privilege('fixture_backup_reader', 'public.users', 'SELECT') AS permitted")).rows[0].permitted, true);
    assert.equal((await prisma.group_members.findFirst({ where: { user_id: fixture.userId, group_id: fixture.groupId } }))?.role, 'admin');
    const expectedBytes = fixture.iconBytes ? Buffer.from(fixture.iconBytes, 'base64') : bytes;
    assert.deepEqual(await getStandaloneGroupIcon(fixture.groupId, fixture.version), { body: expectedBytes, contentType: 'image/png' });
    assert.equal((await fetch(new URL(`/group-icons/${fixture.groupId}/icon/${fixture.version}`, endpoint))).status, 403);
    console.log('Restored database, roles, Auth.js, application icon and anonymous denial verified.');
  } else {
    throw new Error('Usage: rehearse-garage-fixture.mts seed|capture|verify');
  }
} finally {
  await pg.end();
  await prisma.$disconnect();
}
