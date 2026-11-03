import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { createClient } from '@supabase/supabase-js';
import {
  readStandaloneGroupAdminNotifications,
  saveStandaloneGroupAdminPreferences,
  saveStandaloneGroupAdminRoles,
  saveStandaloneGroupAdminWebhook,
} from '@/server/admin-discord-settings';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: () => 'postgres' }));
jest.mock('@/server/discord', () => ({ webhookSession: jest.fn() }));
jest.mock('@/server/admin-discord-settings', () => ({
  readStandaloneGroupAdminNotifications: jest.fn(),
  saveStandaloneGroupAdminPreferences: jest.fn(),
  saveStandaloneGroupAdminRoles: jest.fn(),
  saveStandaloneGroupAdminWebhook: jest.fn(),
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneGroupAdminNotifications);
const mockSavePreferences = jest.mocked(saveStandaloneGroupAdminPreferences);
const mockSaveRoles = jest.mocked(saveStandaloneGroupAdminRoles);
const mockSaveWebhook = jest.mocked(saveStandaloneGroupAdminWebhook);
const groupId = '11111111-1111-4111-8111-111111111111';
const request = (url?: string, body: unknown = {}) => ({
  nextUrl: new URL(url || `http://localhost/api/group/admin-notifications?group_id=${groupId}`),
  json: async () => body,
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  mockRead.mockResolvedValue({ configured: false, role_mentions: {}, categories: {}, logs: [], hasMore: false });
  mockSavePreferences.mockResolvedValue({ success: true });
  mockSaveRoles.mockResolvedValue({ success: true });
  mockSaveWebhook.mockResolvedValue({ configured: true });
});

it('uses signed PostgreSQL identity for reads and all settings mutations without Supabase', async () => {
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId, 0);
  expect((await POST(request('', { group_id: groupId, webhook_url: 'https://discord.com/api/webhooks/123456789012345678/token' }))).status).toBe(200);
  expect(mockSaveWebhook).toHaveBeenCalledWith('signed-user', groupId, 'https://discord.com/api/webhooks/123456789012345678/token');
  expect((await POST(request('', { group_id: groupId, role_mentions: { group_created: '123456789012345678' } }))).status).toBe(200);
  expect(mockSaveRoles).toHaveBeenCalledWith('signed-user', groupId, { group_created: '123456789012345678' });
  expect((await POST(request('', { group_id: groupId, categories: { group_created: false }, role_mentions: {} }))).status).toBe(200);
  expect(mockSavePreferences).toHaveBeenCalledWith('signed-user', groupId, { group_created: false }, {});
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects invalid input and unauthenticated writes before any database client is created', async () => {
  expect((await POST(request('', { group_id: groupId, webhook_url: 'https://example.com/hook' }))).status).toBe(400);
  expect((await POST(request('', { group_id: groupId, categories: { unknown: false }, role_mentions: {} }))).status).toBe(400);
  auth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request('', { group_id: groupId, webhook_url: '' }))).status).toBe(401);
  expect(createClient).not.toHaveBeenCalled();
});
