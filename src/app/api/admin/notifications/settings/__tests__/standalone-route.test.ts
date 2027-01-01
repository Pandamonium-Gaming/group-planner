import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { createClient } from '@supabase/supabase-js';
import {
  readStandaloneSiteAdminNotifications,
  saveStandaloneSiteAdminPreferences,
  saveStandaloneSiteAdminWebhook,
} from '@/server/admin-discord-settings';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/data/backend', () => ({ getDataBackend: () => 'postgres' }));
jest.mock('@/server/site-admin', () => ({
  siteAdminContext: jest.fn(),
  standaloneSiteAdminContext: jest.fn(),
}));
jest.mock('@/server/admin-discord-settings', () => ({
  readStandaloneSiteAdminNotifications: jest.fn(),
  saveStandaloneSiteAdminPreferences: jest.fn(),
  saveStandaloneSiteAdminWebhook: jest.fn(),
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
const { standaloneSiteAdminContext } = jest.requireMock('@/server/site-admin') as { standaloneSiteAdminContext: jest.Mock };
const mockRead = jest.mocked(readStandaloneSiteAdminNotifications);
const mockSavePreferences = jest.mocked(saveStandaloneSiteAdminPreferences);
const mockSaveWebhook = jest.mocked(saveStandaloneSiteAdminWebhook);
const request = (url?: string, body: unknown = {}) => ({
  nextUrl: new URL(url || 'http://localhost/api/admin/notifications/settings'),
  json: async () => body,
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  standaloneSiteAdminContext.mockResolvedValue({ userId: 'signed-admin', allowed: true });
  mockRead.mockResolvedValue({ configured: false, role_mentions: {}, categories: {}, logs: [], hasMore: false });
  mockSavePreferences.mockResolvedValue({ success: true });
  mockSaveWebhook.mockResolvedValue({ configured: true });
  delete process.env.ADMIN_DISCORD_ROLE_MENTIONS;
});

it('reads and writes site notification settings through signed PostgreSQL APIs only', async () => {
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith(0, {});
  expect((await POST(request('', { webhook_url: 'https://discord.com/api/webhooks/123456789012345678/token' }))).status).toBe(200);
  expect(mockSaveWebhook).toHaveBeenCalledWith('signed-admin', 'https://discord.com/api/webhooks/123456789012345678/token');
  expect((await POST(request('', { categories: { account_registered: false }, role_mentions: {} }))).status).toBe(200);
  expect(mockSavePreferences).toHaveBeenCalledWith('signed-admin', { account_registered: false }, {});
  expect(createClient).not.toHaveBeenCalled();
});

it('requires a signed site administrator and rejects invalid settings', async () => {
  standaloneSiteAdminContext.mockResolvedValue({ userId: 'signed-user', allowed: false });
  expect((await GET(request())).status).toBe(403);
  expect((await POST(request('', { webhook_url: 'https://example.com/hook' }))).status).toBe(403);
  standaloneSiteAdminContext.mockResolvedValue({ userId: null, allowed: false });
  expect((await GET(request())).status).toBe(401);
  standaloneSiteAdminContext.mockResolvedValue({ userId: 'signed-admin', allowed: true });
  expect((await POST(request('', { categories: { unknown: false }, role_mentions: {} }))).status).toBe(400);
  expect(createClient).not.toHaveBeenCalled();
});
