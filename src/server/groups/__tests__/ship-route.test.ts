import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { POST, DELETE } from '@/app/api/group/ships/route';
import { GET } from '@/app/api/group/ships-overview/route';
import { MemberRequestError } from '../member-request';
import { mutateStandaloneShip, readStandaloneShips } from '../ship-service';
import { shipOverviewCharacterColumns } from '../ship-contract';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../ship-service', () => ({ mutateStandaloneShip: jest.fn(), readStandaloneShips: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneShips);
const mockMutate = jest.mocked(mutateStandaloneShip);
const originalBackend = process.env.APP_DATA_BACKEND;
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const characterOrderCalls: Array<[string, { ascending?: boolean }?]> = [];

const request = (body: unknown = {}, badJson = false, url = 'http://localhost/api/group/ships-overview?group_id=group-1') => ({
  url,
  nextUrl: new URL(url),
  json: async () => { if (badJson) throw new SyntaxError('Bad JSON'); return body; },
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  characterOrderCalls.length = 0;
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  if (originalSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
  if (originalSupabaseServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalSupabaseServiceRoleKey;
  jest.restoreAllMocks();
});

it('denies unauthenticated overview/add/delete without creating remote clients', async () => {
  auth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  expect((await DELETE(request())).status).toBe(401);
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockMutate).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('uses the signed identity and Star Citizen scope for all standalone ship routes', async () => {
  mockRead.mockResolvedValue({ characters: [], ships: [], ownCharacterIds: [] });
  mockMutate.mockResolvedValue({ success: true });
  const body = { group_id: 'group-1', user_id: 'spoofed-user' };
  expect((await GET(request())).status).toBe(200);
  expect((await POST(request(body))).status).toBe(200);
  expect((await DELETE(request(body))).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1', 'starcitizen');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body, 'add');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body, 'delete');
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects non-Star-Citizen overview requests in the legacy path', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  const response = await GET(request({}, false, 'http://localhost/api/group/ships-overview?group_id=group-1&game_slug=wowforever'));

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Ships require Star Citizen' });
  expect(mockRead).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('requires an approved legacy membership and reads only Star Citizen characters', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const membershipQuery = {
    eq: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue({ data: { role: 'member' }, error: null }),
  };
  membershipQuery.eq.mockReturnValue(membershipQuery);
  const characterQuery = {
    eq: jest.fn(),
    order: jest.fn(),
    then: (resolve: (value: { data: never[]; error: null }) => unknown) => resolve({ data: [], error: null }),
  };
  characterQuery.eq.mockReturnValue(characterQuery);
  characterQuery.order.mockImplementation((column: string, options?: { ascending?: boolean }) => {
    characterOrderCalls.push([column, options]);
    return characterQuery;
  });
  const characterSelect = jest.fn(() => characterQuery);
  const from = jest.fn((table: string) => {
    if (table === 'group_members') return { select: jest.fn(() => membershipQuery) };
    if (table === 'members') return { select: characterSelect };
    throw new Error(`Unexpected table: ${table}`);
  });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await GET(request());

  expect(response.status).toBe(200);
  expect(characterQuery.eq).toHaveBeenCalledWith('game_slug', 'starcitizen');
  expect(characterSelect).toHaveBeenCalledWith(shipOverviewCharacterColumns);
  expect(characterOrderCalls).toEqual([
    ['is_main', { ascending: false }],
    ['name', { ascending: true }],
    ['id', { ascending: true }],
  ]);

  membershipQuery.maybeSingle.mockResolvedValueOnce({ data: { role: 'pending' }, error: null });
  const pendingResponse = await GET(request());
  expect(pendingResponse.status).toBe(403);
  expect(characterSelect).toHaveBeenCalledTimes(1);
});

it('reports malformed requests, domain errors and unexpected failures without a remote fallback or leaked details', async () => {
  expect((await POST(request({}, true))).status).toBe(400);
  mockMutate.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await DELETE(request())).status).toBe(403);
  mockRead.mockRejectedValue(new Error('Private connection detail'));
  const result = await GET(request());
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ error: 'Ship request failed' });
  expect(createClient).not.toHaveBeenCalled();
});
