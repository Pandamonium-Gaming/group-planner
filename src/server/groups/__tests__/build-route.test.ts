import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '@/app/api/group/builds/route';
import { MemberRequestError } from '../member-request';
import { mutateStandaloneBuild, readStandaloneBuilds } from '../build-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../build-service', () => ({ mutateStandaloneBuild: jest.fn(), readStandaloneBuilds: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneBuilds);
const mockMutate = jest.mocked(mutateStandaloneBuild);
const originalBackend = process.env.APP_DATA_BACKEND;

const request = (body: unknown = {}, query = '', badJson = false) => ({
  nextUrl: new URL(`http://localhost/api/group/builds${query}`),
  json: async () => { if (badJson) throw new SyntaxError('Bad JSON'); return body; },
}) as NextRequest;

beforeEach(() => {
  jest.resetAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  jest.restoreAllMocks();
});

it('allows anonymous reads through visibility checks but denies anonymous writes', async () => {
  auth.mockResolvedValue(null);
  mockRead.mockResolvedValue({ builds: [], current_user_id: null });
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ builds: [], current_user_id: null });
  expect(mockRead).toHaveBeenCalledWith(null, null, null);
  expect((await POST(request())).status).toBe(401);
  expect(mockMutate).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('uses signed application identity for reads, comments and mutations', async () => {
  mockRead.mockResolvedValue({ comments: [] });
  mockMutate.mockResolvedValue({ success: true });
  await GET(request({}, '?group_id=group-1&comments_for=build-1'));
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1', 'build-1');
  const body = { action: 'like', id: 'build-1', user_id: 'forged' };
  expect((await POST(request(body))).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
  expect(createClient).not.toHaveBeenCalled();
});

it('surfaces domain and malformed-request errors without leaking unexpected failures', async () => {
  expect((await POST(request({}, '', true))).status).toBe(400);
  mockMutate.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await POST(request())).status).toBe(403);
  mockRead.mockRejectedValue(new Error('Private connection detail'));
  const result = await GET(request());
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ error: 'Build request failed' });
  expect(console.error).toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});
