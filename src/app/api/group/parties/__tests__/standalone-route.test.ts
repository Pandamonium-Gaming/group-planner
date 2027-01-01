/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { mutateStandaloneParty, readStandaloneParties } from '@/server/groups/party-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/party-service', () => ({
  canEdit: jest.fn(), mutateStandaloneParty: jest.fn(), readStandaloneParties: jest.fn(), validatePartyChanges: jest.fn(),
}));

const mockUser = jest.mocked(getRequestUser);
const mockBackend = jest.mocked(getDataBackend);
const mockRead = jest.mocked(readStandaloneParties);
const mockMutate = jest.mocked(mutateStandaloneParty);
const { getGroupPermissionsSnapshot } = jest.requireMock('@/server/permissions/group-permissions-service') as {
  getGroupPermissionsSnapshot: jest.Mock;
};
const { createClient } = jest.requireMock('@supabase/supabase-js') as { createClient: jest.Mock };
const groupId = '11111111-1111-4111-8111-111111111111';
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const request = (url = `http://localhost/api/group/parties?group_id=${groupId}`, body: unknown = {}) => ({
  nextUrl: new URL(url),
  json: async () => body,
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  mockBackend.mockReturnValue('postgres');
  mockUser.mockResolvedValue({ id: 'signed-user', discordId: null } as never);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (originalSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
  if (originalSupabaseKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalSupabaseKey;
  jest.restoreAllMocks();
});

it('uses signed PostgreSQL identity for party reads and mutations', async () => {
  mockRead.mockResolvedValue([]);
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);
  expect((await POST(request('http://localhost/api/group/parties', { action: 'delete_party', group_id: groupId }))).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', { action: 'delete_party', group_id: groupId });
});

it('rejects anonymous calls and reports validation/service failures explicitly', async () => {
  mockUser.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  mockUser.mockResolvedValue({ id: 'signed-user', discordId: null } as never);
  expect((await GET(request('http://localhost/api/group/parties'))).status).toBe(400);
  const malformed = request();
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
  expect(mockBackend).toHaveBeenCalled();
});

it('serves authorized reads from Supabase using the shared API', async () => {
  mockBackend.mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  getGroupPermissionsSnapshot.mockResolvedValue({
    groupId, userId: 'signed-user', role: 'member', permissions: ['parties_read'],
  });
  const query = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
  };
  createClient.mockReturnValue({ from: jest.fn(() => query) });

  const result = await GET(request());

  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ parties: [] });
  expect(mockRead).not.toHaveBeenCalled();
});
