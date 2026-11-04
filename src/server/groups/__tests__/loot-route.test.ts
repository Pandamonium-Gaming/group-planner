import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '@/app/api/group/loot/route';
import { MemberRequestError } from '../member-request';
import { mutateStandaloneLoot, readStandaloneLoot } from '../loot-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../loot-service', () => ({ mutateStandaloneLoot: jest.fn(), readStandaloneLoot: jest.fn() }));

const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneLoot);
const mockMutate = jest.mocked(mutateStandaloneLoot);
const originalBackend = process.env.APP_DATA_BACKEND;

function request(body: unknown = {}, badJson = false) {
  return {
    nextUrl: new URL('http://localhost/api/group/loot?group_id=group-1'),
    json: async () => { if (badJson) throw new SyntaxError('Invalid JSON'); return body; },
  } as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  jest.restoreAllMocks();
});

it('denies unsigned requests without creating remote clients', async () => {
  auth.mockResolvedValue(null);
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

it('returns unavailable for the Supabase backend without invoking PostgreSQL services', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  expect((await GET(request())).status).toBe(501);
  expect((await POST(request())).status).toBe(501);
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockMutate).not.toHaveBeenCalled();
});
