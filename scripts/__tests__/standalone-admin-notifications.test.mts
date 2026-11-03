import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import {
  readStandaloneGroupAdminNotifications,
  readStandaloneSiteAdminNotifications,
  saveStandaloneGroupAdminPreferences,
  saveStandaloneGroupAdminRoles,
  saveStandaloneGroupAdminWebhook,
  saveStandaloneSiteAdminPreferences,
  saveStandaloneSiteAdminWebhook,
} from '../../src/server/admin-discord-settings.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone admin notification settings use signed PostgreSQL authorization and transactions', { skip: !connectionString }, async () => {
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
  const memberId = randomUUID();
  const token = randomUUID();
  const groupWebhook = `https://discord.com/api/webhooks/123456789012345678/${token}-group`;
  const siteWebhook = `https://discord.com/api/webhooks/123456789012345678/${token}-site`;
  await database.groups.deleteMany({ where: { slug: { startsWith: 'notifications-' } } });
  await database.public_users.deleteMany({ where: { display_name: { startsWith: 'Notification fixture ' } } });
  const leftovers = await database.admin_discord_destinations.findMany({
    where: { OR: [{ webhook_url: { endsWith: '-group' } }, { webhook_url: { endsWith: '-site' } }] }, select: { id: true },
  });
  if (leftovers.length) {
    await database.admin_discord_notifications.deleteMany({ where: { destination_id: { in: leftovers.map(row => row.id) } } });
    await database.group_admin_discord.deleteMany({ where: { destination_id: { in: leftovers.map(row => row.id) } } });
    await database.site_admin_discord.deleteMany({ where: { destination_id: { in: leftovers.map(row => row.id) } } });
    await database.admin_discord_destinations.deleteMany({ where: { id: { in: leftovers.map(row => row.id) } } });
  }
  const originalSite = await database.site_admin_discord.findUnique({ where: { id: true } });
  assert.equal(originalSite, null, 'The isolated rehearsal database must not contain site notification settings');
  try {
    await database.public_users.createMany({ data: [adminId, memberId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Notification fixture ${index}`,
    })) });
    await database.groups.create({ data: { id: groupId, slug: `notifications-${groupId}`, name: 'Local notifications', created_by: adminId } });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: adminId, role: 'admin' },
      { group_id: groupId, user_id: memberId, role: 'member' },
    ] });
    await database.admin_discord_notifications.create({
      data: { group_id: groupId, group_name: 'Local notifications', kind: 'member_joined', destination: 'group', changes: {} },
    });

    await assert.rejects(readStandaloneGroupAdminNotifications(memberId, groupId, 0),
      (error: unknown) => error instanceof MemberRequestError && error.status === 403);
    const empty = await readStandaloneGroupAdminNotifications(adminId, groupId, 0);
    assert.equal(empty.configured, false);
    assert.equal(empty.logs.some(row => row.kind === 'member_joined'), true);
    assert.equal('webhook_url' in empty, false);

    await assert.rejects(saveStandaloneGroupAdminWebhook(memberId, groupId, groupWebhook),
      (error: unknown) => error instanceof MemberRequestError && error.status === 403);
    assert.deepEqual(await saveStandaloneGroupAdminWebhook(adminId, groupId, groupWebhook), { configured: true });
    assert.deepEqual(await saveStandaloneGroupAdminWebhook(adminId, groupId, groupWebhook), { configured: true });
    assert.equal(await database.admin_discord_destinations.count({ where: { webhook_url: groupWebhook } }), 1);
    await saveStandaloneGroupAdminRoles(adminId, groupId, { webhook_changed: '123456789012345678' });
    await saveStandaloneGroupAdminRoles(adminId, groupId, { webhook_changed: '123456789012345678' });
    await saveStandaloneGroupAdminPreferences(adminId, groupId,
      { member_joined: false }, { webhook_changed: '123456789012345678' });

    const config = await database.group_admin_discord.findUniqueOrThrow({ where: { group_id: groupId } });
    assert.deepEqual(config.categories, { member_joined: false });
    assert.deepEqual(config.role_mentions, { webhook_changed: '123456789012345678' });
    assert.equal(config.updated_by, adminId);
    const history = await database.admin_discord_notifications.findMany({
      where: { group_id: groupId, destination: 'group' }, orderBy: { created_at: 'asc' },
    });
    assert.equal(history.filter(row => row.kind === 'member_joined').every(row => row.status === 'skipped'), true);
    assert.equal(history.filter(row => row.changes && JSON.stringify(row.changes).includes('notification_role_mentions')).length, 1);
    assert.equal(history.filter(row => row.changes && JSON.stringify(row.changes).includes('notification_preferences')).length, 1);
    assert.equal((await readStandaloneGroupAdminNotifications(adminId, groupId, 0)).configured, true);

    const site = await saveStandaloneSiteAdminWebhook(adminId, siteWebhook);
    assert.deepEqual(site, { configured: true });
    await saveStandaloneSiteAdminPreferences(adminId, { group_created: false }, { group_created: '123456789012345678' });
    const siteRead = await readStandaloneSiteAdminNotifications(0, { account_registered: '123456789012345678' });
    assert.equal(siteRead.configured, true);
    assert.deepEqual(siteRead.categories, { group_created: false });
    assert.deepEqual(siteRead.role_mentions, { group_created: '123456789012345678' });
    assert.equal(siteRead.logs.some(row => row.kind === 'webhook_changed'), true);

    await assert.rejects(saveStandaloneGroupAdminPreferences(adminId, groupId, { unknown: false }, {}),
      (error: unknown) => error instanceof MemberRequestError && error.status === 400);
    await assert.rejects(saveStandaloneSiteAdminWebhook(adminId, 'https://example.com/hook'),
      (error: unknown) => error instanceof MemberRequestError && error.status === 400);
  } finally {
    await database.admin_discord_notifications.deleteMany({ where: { OR: [{ group_id: groupId }, { actor_id: adminId, destination: 'site' }] } });
    await database.group_admin_discord.deleteMany({ where: { group_id: groupId } });
    await database.groups.deleteMany({ where: { id: groupId } });
    if (originalSite) {
      await database.site_admin_discord.upsert({
        where: { id: true },
        create: {
          id: true, webhook_override: originalSite.webhook_override, destination_id: originalSite.destination_id,
          role_mentions: originalSite.role_mentions ?? undefined, categories: originalSite.categories, updated_by: originalSite.updated_by,
          updated_at: originalSite.updated_at,
        },
        update: {
          webhook_override: originalSite.webhook_override, destination_id: originalSite.destination_id,
          role_mentions: originalSite.role_mentions ?? undefined, categories: originalSite.categories, updated_by: originalSite.updated_by,
          updated_at: originalSite.updated_at,
        },
      });
    } else {
      await database.site_admin_discord.deleteMany({ where: { id: true } });
    }
    const destinations = await database.admin_discord_destinations.findMany({
      where: { webhook_url: { in: [groupWebhook, siteWebhook] } }, select: { id: true },
    });
    if (destinations.length) {
      await database.admin_discord_notifications.deleteMany({ where: { destination_id: { in: destinations.map(row => row.id) } } });
    }
    await database.admin_discord_destinations.deleteMany({ where: { webhook_url: { in: [groupWebhook, siteWebhook] } } });
    await database.public_users.deleteMany({ where: { id: { in: [adminId, memberId] } } });
  }
});
