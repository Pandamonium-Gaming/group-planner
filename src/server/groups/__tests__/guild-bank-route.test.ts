import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '@/app/api/group/bank/route';
import { MemberRequestError } from '../member-request';
import { mutateStandaloneGuildBank, readStandaloneGuildBank } from '../guild-bank-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../guild-bank-service', () => ({
  mutateStandaloneGuildBank: jest.fn(),
  readStandaloneGuildBank: jest.fn(),
}));

const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneGuildBank);
const mockMutate = jest.mocked(mutateStandaloneGuildBank);
const originalBackend = process.env.APP_DATA_BACKEND;

function request(body: unknown = {}, badJson = false) {
  return {
    nextUrl: new URL('http://localhost/api/group/bank?group_id=group-1'),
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

it('denies unauthenticated reads and writes without creating remote clients', async () => {
  auth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockMutate).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('uses only the signed identity for bank reads and mutations', async () => {
  mockRead.mockResolvedValue({ bank: null, inventory: [], transactions: [], requests: [], resourceCatalog: [] });
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  const body = { action: 'deposit', group_id: 'group-1', user_id: 'spoofed-user' };
  expect((await POST(request(body))).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1');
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

it('returns unavailable for non-PostgreSQL backend', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  expect((await GET(request())).status).toBe(501);
  expect((await POST(request())).status).toBe(501);
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockMutate).not.toHaveBeenCalled();
});
