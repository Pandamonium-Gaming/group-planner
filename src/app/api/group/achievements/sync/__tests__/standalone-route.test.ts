import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { createClient } from '@supabase/supabase-js';
import { getRequestUser } from '@/server/auth/request-user';
import { readStandaloneAchievements, syncStandaloneAchievements, updateStandaloneAchievementProgress } from '@/server/groups/achievement-service';
jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: () => 'postgres' }));
jest.mock('@/server/groups/achievement-service', () => ({
  readStandaloneAchievements: jest.fn(), syncStandaloneAchievements: jest.fn(), updateStandaloneAchievementProgress: jest.fn(),
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
const mockRequestUser = jest.mocked(getRequestUser);
const mockRead = jest.mocked(readStandaloneAchievements);
const mockSync = jest.mocked(syncStandaloneAchievements);
const mockProgress = jest.mocked(updateStandaloneAchievementProgress);
const groupId = '11111111-1111-4111-8111-111111111111';
const request = (url?: string, body: unknown = {}) => ({
  nextUrl: new URL(url || `http://localhost/api/group/achievements/sync?group_id=${groupId}`), json: async () => body,
}) as NextRequest;
beforeEach(() => {
  jest.clearAllMocks();
  mockRequestUser.mockResolvedValue({
    id: 'signed-user', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
  });
  mockRead.mockResolvedValue({ achievements: [] });
  mockSync.mockResolvedValue({ success: true, updated: 1, achievements: [] });
  mockProgress.mockResolvedValue({ success: true });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
it('uses signed identity for reads and syncs, without initializing a Supabase client', async () => {
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);
  expect((await POST(request('', { action: 'sync', group_id: groupId }))).status).toBe(200);
  expect(mockSync).toHaveBeenCalledWith('signed-user', groupId);
  expect(createClient).not.toHaveBeenCalled();
  mockRequestUser.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request('', { action: 'sync', group_id: groupId }))).status).toBe(401);
});
it('validates progress updates and reports service authorization errors', async () => {
  expect((await POST(request('', { action: 'update_progress', group_id: groupId, achievement_id: 'achievement-id', value: 9 }))).status).toBe(200);
  expect(mockProgress).toHaveBeenCalledWith('signed-user', groupId, 'achievement-id', 9);
  expect((await POST(request('', { action: 'unexpected', group_id: groupId }))).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
});
