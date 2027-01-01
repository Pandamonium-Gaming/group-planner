/** @jest-environment node */
import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '../route';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { mutateStandaloneFreehold, readStandaloneFreeholds } from '@/server/groups/freehold-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
jest.mock('@/server/groups/freehold-service', () => ({
  ...jest.requireActual('@/server/groups/freehold-service'),
  mutateStandaloneFreehold: jest.fn(), readStandaloneFreeholds: jest.fn(),
}));

const mockRequestUser = jest.mocked(getRequestUser);
const mockCreateClient = jest.mocked(createClient);
const mockBackend = jest.mocked(getDataBackend);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const mockRead = jest.mocked(readStandaloneFreeholds);
const mockMutate = jest.mocked(mutateStandaloneFreehold);
const groupId = '11111111-1111-4111-8111-111111111111';
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const request = (url = `http://localhost/api/group/freeholds?group_id=${groupId}`, body: unknown = {}) => ({
  nextUrl: new URL(url),
  json: async () => body,
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  mockBackend.mockReturnValue('postgres');
  mockRequestUser.mockResolvedValue({
    id: 'signed-user', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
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

it('uses signed PostgreSQL identity for freehold reads and mutations', async () => {
  mockRead.mockResolvedValue({ freeholds: [], myFreeholdId: null });
  mockMutate.mockResolvedValue({ success: true });
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ freeholds: [], myFreeholdId: null });
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);
  const body = { action: 'delete_freehold', group_id: groupId, freehold_id: 'freehold-id', owner_id: 'forged-user' };
  expect((await POST(request('http://localhost/api/group/freeholds', body))).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
});

it('rejects anonymous calls and malformed requests explicitly', async () => {
  mockRequestUser.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  mockRequestUser.mockResolvedValue({
    id: 'signed-user', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
  });
  expect((await GET(request('http://localhost/api/group/freeholds'))).status).toBe(400);
  const malformed = request('http://localhost/api/group/freeholds');
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
});

it('reads legacy freeholds through the authenticated API with effective permissions', async () => {
  mockBackend.mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  mockPermissions.mockResolvedValue({
    groupId, userId: 'signed-user', role: 'admin', permissions: [],
  });
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    order: jest.fn(),
    then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(resolve),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.order.mockReturnValue(query);
  mockCreateClient.mockReturnValue({ from: jest.fn().mockReturnValue(query) } as never);
  const response = await GET(request());
  expect(await response.json()).toEqual({ freeholds: [], myFreeholdId: null });
  expect(response.status).toBe(200);
  expect(mockPermissions).toHaveBeenCalledWith(groupId, ['signed-user']);
  expect(mockRead).not.toHaveBeenCalled();
});

it('denies a member from managing another user freehold', async () => {
  mockBackend.mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  mockPermissions.mockResolvedValue({
    groupId, userId: 'signed-user', role: 'member', permissions: [],
  });
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue({
      data: { id: '22222222-2222-4222-8222-222222222222', group_id: groupId, owner_id: 'other-user' },
      error: null,
    }),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  mockCreateClient.mockReturnValue({ from: jest.fn().mockReturnValue(query) } as never);

  const response = await POST(request('http://localhost/api/group/freeholds', {
    action: 'delete_freehold',
    group_id: groupId,
    freehold_id: '22222222-2222-4222-8222-222222222222',
  }));
  expect(response.status).toBe(403);
  expect(mockMutate).not.toHaveBeenCalled();
});
