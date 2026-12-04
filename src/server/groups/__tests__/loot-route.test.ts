import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '@/app/api/group/loot/route';
import { MemberRequestError } from '../member-request';
import { mutateStandaloneLoot, readStandaloneLoot } from '../loot-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../loot-service', () => ({ mutateStandaloneLoot: jest.fn(), readStandaloneLoot: jest.fn() }));

const { getRequestUser } = jest.requireMock('@/server/auth/request-user') as { getRequestUser: jest.Mock };
const { getGroupPermissionsSnapshot } = jest.requireMock('@/server/permissions/group-permissions-service') as {
  getGroupPermissionsSnapshot: jest.Mock;
};
const mockRead = jest.mocked(readStandaloneLoot);
const mockMutate = jest.mocked(mutateStandaloneLoot);
const originalBackend = process.env.APP_DATA_BACKEND;
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function request(body: unknown = {}, badJson = false, groupId = 'group-1') {
  return {
    nextUrl: new URL(`http://localhost/api/group/loot?group_id=${groupId}`),
    json: async () => { if (badJson) throw new SyntaxError('Invalid JSON'); return body; },
  } as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  getRequestUser.mockResolvedValue({ id: 'signed-user', discordId: null });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  if (originalSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
  if (originalSupabaseKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalSupabaseKey;
  jest.restoreAllMocks();
});

it('denies unsigned requests without creating remote clients', async () => {
  getRequestUser.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockMutate).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('uses the signed identity for reads and mutations', async () => {
  mockRead.mockResolvedValue({ lootSystem: null, leaderboard: [], lootHistory: [] });
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  const body = { action: 'award_points', group_id: 'group-1', user_id: 'spoofed-user' };
  expect((await POST(request(body))).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
  expect(createClient).not.toHaveBeenCalled();
});

it('returns explicit malformed, domain and unexpected failure responses', async () => {
  expect((await POST(request({}, true))).status).toBe(400);
  mockRead.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await GET(request())).status).toBe(403);
  mockMutate.mockRejectedValue(new Error('Private database detail'));
  const result = await POST(request());
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ error: 'Loot request failed' });
  expect(createClient).not.toHaveBeenCalled();
});

it('keeps mutation identity derived from the authenticated request', async () => {
  const body = { action: 'award_points', group_id: 'group-1', user_id: 'spoofed-user' };
  await POST(request(body));
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
});

it('serves authorized Supabase reads through the API instead of returning unavailable', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  getGroupPermissionsSnapshot.mockResolvedValue({
    groupId: 'group-1', userId: 'signed-user', role: 'member', permissions: [],
  });
  const systemQuery = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
  };
  const client = { from: jest.fn(() => systemQuery) };
  jest.mocked(createClient).mockReturnValue(client as never);

  const result = await GET(request({}, false, '00000000-0000-0000-0000-000000000001'));

  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ lootSystem: null, leaderboard: [], lootHistory: [] });
  expect(client.from).toHaveBeenCalledWith('loot_systems');
});
