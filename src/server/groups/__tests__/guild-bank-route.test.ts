import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '@/app/api/group/bank/route';
import { MemberRequestError } from '../member-request';
import { mutateStandaloneGuildBank, readStandaloneGuildBank } from '../guild-bank-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../guild-bank-service', () => ({
  bankGame: jest.requireActual('../guild-bank-service').bankGame,
  mutateStandaloneGuildBank: jest.fn(),
  readStandaloneGuildBank: jest.fn(),
}));

const { getRequestUser } = jest.requireMock('@/server/auth/request-user') as { getRequestUser: jest.Mock };
const { getGroupPermissionsSnapshot } = jest.requireMock('@/server/permissions/group-permissions-service') as {
  getGroupPermissionsSnapshot: jest.Mock;
};
const mockRead = jest.mocked(readStandaloneGuildBank);
const mockMutate = jest.mocked(mutateStandaloneGuildBank);
const originalBackend = process.env.APP_DATA_BACKEND;
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function request(body: unknown = {}, badJson = false) {
  return {
    nextUrl: new URL('http://localhost/api/group/bank?group_id=group-1'),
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

it('denies unauthenticated reads and writes without creating remote clients', async () => {
  getRequestUser.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockMutate).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('passes the selected game to standalone reads and mutations', async () => {
  mockRead.mockResolvedValue({ bank: null, inventory: [], transactions: [], requests: [], resourceCatalog: [] });
  mockMutate.mockResolvedValue({ success: true });
  const body = { action: 'deposit', group_id: 'group-1', game_slug: 'wowforever' };
  const scopedRequest = {
    ...request(body),
    nextUrl: new URL('http://localhost/api/group/bank?group_id=group-1&game_slug=wowforever'),
  } as NextRequest;
  expect((await GET(scopedRequest)).status).toBe(200);
  expect((await POST(scopedRequest)).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1', 'wowforever');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
  expect(createClient).not.toHaveBeenCalled();
});

it('sends legacy money transactions through the atomic RPC with the authenticated actor', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  getGroupPermissionsSnapshot.mockResolvedValue({
    groupId: '11111111-1111-4111-8111-111111111111', userId: 'signed-user', role: 'member',
    permissions: ['guild_bank_deposit'],
  });
  const bankQuery = {
    select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: {
      id: 'bank-1', deposit_min_role: 'member', withdraw_min_role: 'officer',
    }, error: null }),
  };
  const rpc = jest.fn().mockResolvedValue({ data: { success: true, gold_balance: 123456 }, error: null });
  jest.mocked(createClient).mockReturnValue({ from: jest.fn().mockReturnValue(bankQuery), rpc } as never);
  const result = await POST(request({ action: 'adjust_gold',
    group_id: '11111111-1111-4111-8111-111111111111', game_slug: 'wowforever',
    amount: 123456, user_id: 'spoofed-user' }));
  expect(result.status).toBe(200);
  expect(bankQuery.eq).toHaveBeenCalledWith('game_slug', 'wowforever');
  expect(rpc).toHaveBeenCalledWith('server_apply_bank_transaction', expect.objectContaining({
    p_bank_id: 'bank-1', p_actor_id: 'signed-user', p_action: 'adjust_gold', p_amount: 123456,
  }));
  rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Forbidden' } });
  expect((await POST(request({ action: 'adjust_gold',
    group_id: '11111111-1111-4111-8111-111111111111', game_slug: 'wowforever', amount: 1 }))).status).toBe(403);
  rpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'Missing migration' } });
  expect((await POST(request({ action: 'adjust_gold',
    group_id: '11111111-1111-4111-8111-111111111111', game_slug: 'wowforever', amount: 1 }))).status).toBe(500);
});

it('rejects legacy requests for a resource outside the selected game', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  getGroupPermissionsSnapshot.mockResolvedValue({
    groupId: '11111111-1111-4111-8111-111111111111', userId: 'signed-user', role: 'member', permissions: [],
  });
  const bankQuery = {
    select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: { id: 'bank-1' }, error: null }),
  };
  const catalogQuery = {
    select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
  };
  const from = jest.fn((table: string) => table === 'resource_catalog' ? catalogQuery : bankQuery);
  jest.mocked(createClient).mockReturnValue({ from } as never);
  const result = await POST(request({ action: 'create_request',
    group_id: '11111111-1111-4111-8111-111111111111', game_slug: 'wowforever',
    resource_id: '22222222-2222-4222-8222-222222222222', quantity: 1 }));
  expect(result.status).toBe(404);
  expect(catalogQuery.eq).toHaveBeenCalledWith('game_slug', 'wowforever');
  expect(from).not.toHaveBeenCalledWith('resource_requests');
});

it('uses only the signed identity for bank reads and mutations', async () => {
  mockRead.mockResolvedValue({ bank: null, inventory: [], transactions: [], requests: [], resourceCatalog: [] });
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  const body = { action: 'deposit', group_id: 'group-1', user_id: 'spoofed-user' };
  expect((await POST(request(body))).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1', 'aoc');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
  expect(createClient).not.toHaveBeenCalled();
});

it('reports malformed requests, domain denials and unexpected failures', async () => {
  expect((await POST(request({}, true))).status).toBe(400);
  mockRead.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await GET(request())).status).toBe(403);
  mockMutate.mockRejectedValue(new Error('Private database detail'));
  const result = await POST(request());
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ error: 'Guild bank request failed' });
  expect(createClient).not.toHaveBeenCalled();
});

it('keeps POST identity derived from the authenticated request rather than the body', async () => {
  const body = { action: 'deposit', group_id: 'group-1', user_id: 'spoofed-user' };
  await POST(request(body));
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
});

it('serves authorized Supabase reads through the API instead of returning unavailable', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  getGroupPermissionsSnapshot.mockResolvedValue({
    groupId: 'group-1', userId: 'signed-user', role: 'member', permissions: ['guild_bank_deposit'],
  });
  const catalogQuery = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
  };
  const bankQuery = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
  };
  const client = {
    from: jest.fn((table: string) => table === 'resource_catalog' ? catalogQuery : bankQuery),
  };
  jest.mocked(createClient).mockReturnValue(client as never);

  const result = await GET(request());

  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ bank: null, inventory: [], resourceCatalog: [] });
  expect(client.from).toHaveBeenCalledWith('guild_banks');
});
