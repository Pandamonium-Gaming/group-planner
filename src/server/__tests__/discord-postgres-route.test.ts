/** @jest-environment node */
import { NextRequest } from 'next/server';
import { POST as proxy } from '@/app/api/discord/route';
import { POST as notify } from '@/app/api/group/events/notify/route';
import { GET as logs } from '@/app/api/group/webhook-logs/route';
import { deliverStandaloneWebhook, readStandaloneDiscordGroup, readStandaloneEventNotificationSubject, readStandaloneWebhookLogs } from '@/server/discord-postgres';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { webhookSession, deliverWebhook } from '@/server/discord';
import { MemberRequestError } from '@/server/groups/member-request';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: () => 'postgres' }));
jest.mock('@/server/discord', () => ({ webhookSession: jest.fn(), deliverWebhook: jest.fn() }));
jest.mock('@/server/discord-postgres', () => ({
  deliverStandaloneWebhook: jest.fn(),
  readStandaloneDiscordGroup: jest.fn(),
  readStandaloneEventNotificationSubject: jest.fn(),
  readStandaloneWebhookLogs: jest.fn(),
}));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockDeliver = jest.mocked(deliverStandaloneWebhook);
const mockGroup = jest.mocked(readStandaloneDiscordGroup);
const mockSubject = jest.mocked(readStandaloneEventNotificationSubject);
const mockLogs = jest.mocked(readStandaloneWebhookLogs);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '11111111-1111-4111-8111-111111111111';
const subjectId = '22222222-2222-4222-8222-222222222222';
const destination = 'https://discord.com/api/webhooks/123456789012345678/private-token';
const event = {
  id: subjectId, group_id: groupId, created_by: 'signed-user', title: 'Raid',
  description: null, event_type: 'raid' as const, starts_at: '2026-11-03T20:00:00.000Z',
  ends_at: null, location: null, max_attendees: null, tanks_min: 0, clerics_min: 0,
  bards_min: 0, ranged_dps_min: 0, melee_dps_min: 0, tanks_max: null, clerics_max: null,
  bards_max: null, ranged_dps_max: null, melee_dps_max: null, allow_combined_dps: false,
  combined_dps_max: null, ror_tanks_min: 0, ror_tanks_max: null, ror_healers_min: 0,
  ror_healers_max: null, ror_dps_min: 0, ror_dps_max: null, is_public: false,
  allow_allied_signups: true, is_cancelled: false, created_at: '2026-11-03T20:00:00.000Z',
  updated_at: '2026-11-03T20:00:00.000Z', game_slug: 'wowforever',
};
const group = {
  id: groupId, name: 'Guild', slug: 'guild', group_webhook_url: destination,
  wowforever_events_webhook_url: destination, wowforever_events_role_id: null,
  discord_announcement_role_id: null, notify_on_events: true, notify_on_announcements: true,
};
const request = (url: string, body: unknown = {}) => ({
  nextUrl: new URL(url),
  json: async () => body,
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  mockPermissions.mockResolvedValue({ groupId, userId: 'signed-user', role: 'admin', permissions: [
    'settings_edit', 'events_create', 'announcements_create',
  ] });
  mockGroup.mockResolvedValue(group as never);
  mockSubject.mockResolvedValue({ kind: 'event', value: event });
  mockDeliver.mockResolvedValue({ success: true });
  mockLogs.mockResolvedValue({ logs: [], hasMore: false });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('uses signed PostgreSQL identity for the webhook proxy and never creates a Supabase session', async () => {
  const response = await proxy(request('http://localhost/api/discord', {
    webhookUrl: destination, payload: { content: 'Test' }, context: { groupId, kind: 'test' },
  }));
  expect(response.status).toBe(200);
  expect(mockDeliver).toHaveBeenCalledWith('signed-user', { groupId, kind: 'test' }, destination, { content: 'Test' }, undefined);
  expect(webhookSession).not.toHaveBeenCalled();
  expect(deliverWebhook).not.toHaveBeenCalled();
});

it('routes saved event notifications through PostgreSQL and preserves event permissions', async () => {
  const response = await notify(request('http://localhost/api/group/events/notify', { event_id: subjectId }));
  expect(response.status).toBe(200);
  expect(mockSubject).toHaveBeenCalledWith(subjectId, false);
  expect(mockDeliver).toHaveBeenCalledWith('signed-user', expect.objectContaining({
    groupId, gameSlug: 'wowforever', kind: 'event', subjectId,
  }), destination, expect.objectContaining({ embeds: expect.any(Array) }));
  expect(webhookSession).not.toHaveBeenCalled();
});

it('reports blocked standalone delivery as an error to interactive callers', async () => {
  mockDeliver.mockResolvedValue({ success: false, skipped: false, error: 'Standalone Discord webhook delivery is disabled' });
  const response = await proxy(request('http://localhost/api/discord', {
    webhookUrl: destination, payload: { content: 'Test' }, context: { groupId, kind: 'test' },
  }));
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    success: false, skipped: false, error: 'Standalone Discord webhook delivery is disabled',
  });
  const eventResponse = await notify(request('http://localhost/api/group/events/notify', { event_id: subjectId }));
  expect(eventResponse.status).toBe(500);
  expect((await eventResponse.json()).error).toMatch(/Discord notification failed/);
});

it('reads admin-only log pages through PostgreSQL and returns service errors', async () => {
  const url = `http://localhost/api/group/webhook-logs?group_id=${groupId}&page=2`;
  const log = {
    id: 'log', game_slug: null, kind: 'test', subject_id: null, actor_id: 'signed-user',
    status: 'sent', http_status: 204, error: null, created_at: new Date('2026-11-03T20:00:00.000Z'),
  };
  mockLogs.mockResolvedValueOnce({ logs: [log], hasMore: true });
  expect(await (await logs(request(url))).json()).toEqual({ logs: [log], hasMore: true });
  expect(mockLogs).toHaveBeenCalledWith('signed-user', groupId, 2);
  mockLogs.mockRejectedValueOnce(new MemberRequestError(403, 'Forbidden'));
  expect((await logs(request(url))).status).toBe(403);
  auth.mockResolvedValue(null);
  expect((await logs(request(url))).status).toBe(401);
  expect(webhookSession).not.toHaveBeenCalled();
});
