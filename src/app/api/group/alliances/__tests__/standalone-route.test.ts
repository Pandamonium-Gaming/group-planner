/** @jest-environment node */
import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '../route';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { mutateStandaloneAlliance, readStandaloneAlliances } from '@/server/groups/alliance-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/groups/alliance-service', () => ({
  mutateStandaloneAlliance: jest.fn(), readStandaloneAlliances: jest.fn(),
}));

const mockRequestUser = jest.mocked(getRequestUser);
const mockBackend = jest.mocked(getDataBackend);
const mockCreateClient = jest.mocked(createClient);
const mockRead = jest.mocked(readStandaloneAlliances);
const mockMutate = jest.mocked(mutateStandaloneAlliance);
const groupId = '11111111-1111-4111-8111-111111111111';
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const request = (url = `http://localhost/api/group/alliances?group_id=${groupId}`, body: unknown = {}) => ({
  nextUrl: new URL(url),
  json: async () => body,
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  mockBackend.mockReturnValue('postgres');
  mockRequestUser.mockResolvedValue({
    id: 'signed-user',
    discordId: null,
    displayName: null,
    discordUsername: null,
    discordAvatar: null,
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  if (originalSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
  if (originalSupabaseKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalSupabaseKey;
});

it('uses signed PostgreSQL identity for alliance reads and mutations', async () => {
  mockRead.mockResolvedValue({ alliances: [] });
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);
  const body = { action: 'invite_group', group_id: groupId, alliance_id: 'alliance-id' };
  expect((await POST(request('http://localhost/api/group/alliances', body))).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
});

it('rejects anonymous calls, malformed requests and service failures', async () => {
  mockRequestUser.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  mockRequestUser.mockResolvedValue({
    id: 'signed-user',
    discordId: null,
    displayName: null,
    discordUsername: null,
    discordAvatar: null,
  });
  expect((await GET(request('http://localhost/api/group/alliances'))).status).toBe(400);
  const malformed = request();
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
});

it('uses the legacy handler when the Supabase backend is selected', async () => {
  mockBackend.mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  const membershipQuery = {
    select: jest.fn(),
    eq: jest.fn(),
    in: jest.fn(),
    then: (resolve: (result: { data: never[]; error: null }) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(resolve),
  };
  membershipQuery.select.mockReturnValue(membershipQuery);
  membershipQuery.eq.mockReturnValue(membershipQuery);
  membershipQuery.in.mockReturnValue(membershipQuery);
  mockCreateClient.mockReturnValue({
    from: jest.fn().mockReturnValue(membershipQuery),
  } as never);
  expect((await GET(request())).status).toBe(403);
  expect(mockRead).not.toHaveBeenCalled();
});

it('returns legacy alliances in the order of the requesting group memberships', async () => {
  mockBackend.mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  const firstAlliance = { id: 'alliance-first', alliance_members: [] };
  const secondAlliance = { id: 'alliance-second', alliance_members: [] };
  const makeQuery = (data: Array<Record<string, unknown>>) => {
    const query = {
      select: jest.fn(),
      eq: jest.fn(),
      in: jest.fn(),
      order: jest.fn(),
      then: (resolve: (result: { data: Array<Record<string, unknown>>; error: null }) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.in.mockReturnValue(query);
    query.order.mockReturnValue(query);
    return query;
  };
  const queries = {
    group_members: makeQuery([{ user_id: 'signed-user', role: 'member' }]),
    alliance_members: makeQuery([
      { alliance_id: 'alliance-first' },
      { alliance_id: 'alliance-second' },
    ]),
    alliances: makeQuery([secondAlliance, firstAlliance]),
  };
  mockCreateClient.mockReturnValue({
    from: jest.fn((table: keyof typeof queries) => queries[table]),
  } as never);

  const response = await GET(request());
  expect(response.status).toBe(200);
  const body = await response.json() as { alliances: Array<{ id: string }> };
  expect(body.alliances.map(alliance => alliance.id)).toEqual([
    'alliance-first',
    'alliance-second',
  ]);
});
