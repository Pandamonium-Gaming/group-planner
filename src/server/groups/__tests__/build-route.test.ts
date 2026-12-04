/** @jest-environment node */
import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '@/app/api/group/builds/route';
import { MemberRequestError } from '../member-request';
import { mutateStandaloneBuild, readStandaloneBuilds } from '../build-service';

jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/authStack', () => ({ getServerAuthStack: () => 'v2' }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../build-service', () => ({ mutateStandaloneBuild: jest.fn(), readStandaloneBuilds: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneBuilds);
const mockMutate = jest.mocked(mutateStandaloneBuild);
const originalBackend = process.env.APP_DATA_BACKEND;
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const request = (body: unknown = {}, query = '', badJson = false) => new NextRequest(
  `http://localhost/api/group/builds${query}`,
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: badJson ? '{' : JSON.stringify(body) },
);

beforeEach(() => {
  jest.resetAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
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

it('only includes guild builds for eligible group members in service-role reads', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const membershipQuery = {
    eq: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
  };
  membershipQuery.eq.mockReturnValue(membershipQuery);
  const buildsQuery = {
    order: jest.fn(),
    or: jest.fn(),
    limit: jest.fn().mockResolvedValue({ data: [], error: null }),
  };
  buildsQuery.order.mockReturnValue(buildsQuery);
  buildsQuery.or.mockReturnValue(buildsQuery);
  const buildSelect = jest.fn().mockReturnValue(buildsQuery);
  const from = jest.fn((table: string) => {
    if (table === 'group_members') return { select: jest.fn(() => membershipQuery) };
    if (table === 'builds') return { select: buildSelect };
    if (table === 'build_likes') {
      return { select: jest.fn(() => ({ eq: jest.fn().mockResolvedValue({ data: [], error: null }) })) };
    }
    throw new Error(`Unexpected table in test mock: ${table}`);
  });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await GET(request({}, '?group_id=group-1'));

  expect(response.status).toBe(200);
  expect(buildsQuery.or).toHaveBeenCalledWith('visibility.eq.public,created_by.eq.signed-user');
  expect(buildSelect).toHaveBeenCalledWith(expect.stringContaining('users:created_by'));

  membershipQuery.maybeSingle.mockResolvedValueOnce({ data: { role: 'member' }, error: null });
  const memberResponse = await GET(request({}, '?group_id=group-1'));
  expect(memberResponse.status).toBe(200);
  expect(buildsQuery.or).toHaveBeenLastCalledWith(
    'visibility.eq.public,created_by.eq.signed-user,and(visibility.eq.guild,group_id.eq.group-1)'
  );
});

it('does not expose comments for a build the requester cannot read', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const buildQuery = {
    eq: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue({
      data: { visibility: 'private', created_by: 'another-user', group_id: null },
      error: null,
    }),
  };
  buildQuery.eq.mockReturnValue(buildQuery);
  const from = jest.fn().mockReturnValue({ select: jest.fn(() => buildQuery) });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await GET(request({}, '?comments_for=private-build'));

  expect(response.status).toBe(404);
  expect(from).toHaveBeenCalledTimes(1);
});

it('orders readable build comments by creation time and ID', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const buildQuery = {
    eq: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue({
      data: { visibility: 'public', created_by: 'another-user', group_id: null },
      error: null,
    }),
  };
  buildQuery.eq.mockReturnValue(buildQuery);
  const commentsQuery: { eq: jest.Mock; order: jest.Mock } = { eq: jest.fn(), order: jest.fn() };
  commentsQuery.eq.mockReturnValue(commentsQuery);
  commentsQuery.order.mockReturnValueOnce(commentsQuery).mockResolvedValueOnce({ data: [], error: null });
  const from = jest.fn((table: string) => {
    if (table === 'builds') return { select: jest.fn(() => buildQuery) };
    if (table === 'build_comments') return { select: jest.fn(() => commentsQuery) };
    throw new Error(`Unexpected table: ${table}`);
  });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await GET(request({}, '?comments_for=public-build'));

  expect(response.status).toBe(200);
  expect(commentsQuery.order.mock.calls).toEqual([
    ['created_at', { ascending: true }],
    ['id', { ascending: true }],
  ]);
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
