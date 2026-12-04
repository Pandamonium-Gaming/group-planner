import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import {
  deliverStandaloneWebhook,
  readStandaloneEventNotificationSubject,
  readStandaloneWebhookLogs,
} from '../../src/server/discord-postgres.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone Discord delivery, event reads and admin log pagination use PostgreSQL only', { skip: !connectionString }, async () => {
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
  const eventId = randomUUID();
  const announcementId = randomUUID();
  const webhook = 'https://discord.com/api/webhooks/123456789012345678/local-test-token';
  const previousFetch = globalThis.fetch;
  const previousEnabled = process.env.STANDALONE_DISCORD_WEBHOOKS_ENABLED;
  await database.groups.create({ data: {
    id: groupId, slug: `discord-local-${groupId}`, name: 'Local Discord fixture',
  } });
  try {
    await database.public_users.createMany({ data: [adminId, memberId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Discord fixture ${index}`,
    })) });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: adminId, role: 'admin' },
      { group_id: groupId, user_id: memberId, role: 'member' },
    ] });
    await database.events.create({ data: {
      id: eventId, group_id: groupId, created_by: adminId, title: 'Local raid',
      starts_at: new Date('2026-11-03T20:00:00.000Z'), game_slug: 'wowforever',
    } });
    await database.announcements.create({ data: {
      id: announcementId, group_id: groupId, created_by: adminId,
      title: 'Local announcement', content: 'Fixture content',
    } });

    const savedEvent = await readStandaloneEventNotificationSubject(eventId, false);
    assert.equal(savedEvent?.kind, 'event');
    if (savedEvent?.kind !== 'event') throw new Error('Expected event notification subject');
    assert.equal(savedEvent.value.starts_at, '2026-11-03T20:00:00.000Z');
    const savedAnnouncement = await readStandaloneEventNotificationSubject(announcementId, true);
    assert.equal(savedAnnouncement?.kind, 'announcement');
    if (savedAnnouncement?.kind !== 'announcement') throw new Error('Expected announcement notification subject');
    assert.equal(savedAnnouncement.value.title, 'Local announcement');

    await assert.rejects(readStandaloneWebhookLogs(memberId, groupId, 0), error =>
      error instanceof Error && 'status' in error && error.status === 403);
    await database.discord_webhook_logs.createMany({ data: Array.from({ length: 52 }, (_, index) => ({
      group_id: groupId, kind: 'test', actor_id: adminId,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, index)),
    })) });
    const firstPage = await readStandaloneWebhookLogs(adminId, groupId, 0);
    const secondPage = await readStandaloneWebhookLogs(adminId, groupId, 1);
    assert.equal(firstPage.logs.length, 50);
    assert.equal(firstPage.hasMore, true);
    assert.equal(secondPage.logs.length, 2);
    assert.equal(secondPage.hasMore, false);
    assert.equal('webhook_url' in firstPage.logs[0], false);

    const requests: string[] = [];
    globalThis.fetch = async (input, init) => {
      requests.push(String(input));
      assert.equal(init?.redirect, 'error');
      return new Response(null, { status: 204 });
    };
    const context = { groupId, kind: 'test' as const };
    delete process.env.STANDALONE_DISCORD_WEBHOOKS_ENABLED;
    assert.deepEqual(await deliverStandaloneWebhook(adminId, context, webhook, { content: 'Local test' }), {
      success: false, skipped: false, error: 'Standalone Discord webhook delivery is disabled',
    });
    assert.equal(requests.length, 0);
    const disabled = await database.discord_webhook_logs.findFirstOrThrow({
      where: { group_id: groupId, actor_id: adminId, kind: 'test', status: 'failed' },
      orderBy: { created_at: 'desc' },
    });
    assert.equal(disabled.error, 'Standalone Discord webhook delivery is disabled');
    assert.deepEqual(await deliverStandaloneWebhook(adminId, context, null, {}, 'Notifications disabled in group settings'), {
      success: true, skipped: true, error: 'Notifications disabled in group settings',
    });
    process.env.STANDALONE_DISCORD_WEBHOOKS_ENABLED = 'false';
    assert.equal((await deliverStandaloneWebhook(adminId, context, webhook, { content: 'Local test' })).success, false);
    assert.equal(requests.length, 0);
    process.env.STANDALONE_DISCORD_WEBHOOKS_ENABLED = 'true';
    assert.deepEqual(await deliverStandaloneWebhook(adminId, context, webhook, { content: 'Local test' }), {
      success: true, skipped: false, error: undefined,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0], webhook);
    const delivery = await database.discord_webhook_logs.findFirstOrThrow({
      where: { group_id: groupId, actor_id: adminId, kind: 'test', status: 'sent' },
      orderBy: { created_at: 'desc' },
    });
    assert.equal(delivery.http_status, 204);
    assert.equal(delivery.error, null);

    assert.deepEqual(await deliverStandaloneWebhook(adminId, context, null, {}, 'Notifications disabled in group settings'), {
      success: true, skipped: true, error: 'Notifications disabled in group settings',
    });
    assert.equal(requests.length, 1);
    const skipped = await database.discord_webhook_logs.findFirstOrThrow({
      where: { group_id: groupId, actor_id: adminId, status: 'skipped' },
      orderBy: { created_at: 'desc' },
    });
    assert.equal(skipped.error, 'Notifications disabled in group settings');
  } finally {
    globalThis.fetch = previousFetch;
    if (previousEnabled === undefined) delete process.env.STANDALONE_DISCORD_WEBHOOKS_ENABLED;
    else process.env.STANDALONE_DISCORD_WEBHOOKS_ENABLED = previousEnabled;
    await database.groups.deleteMany({ where: { id: groupId } });
    await database.public_users.deleteMany({ where: { id: { in: [adminId, memberId] } } });
  }
});
