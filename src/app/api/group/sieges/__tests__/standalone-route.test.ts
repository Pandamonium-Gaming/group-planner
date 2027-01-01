/** @jest-environment node */
import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '../route';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { mutateStandaloneSiege, readStandaloneSieges } from '@/server/groups/siege-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
jest.mock('@/server/groups/siege-service', () => ({
  mutateStandaloneSiege: jest.fn(), readStandaloneSieges: jest.fn(),
}));

const mockRequestUser = jest.mocked(getRequestUser);
const mockCreateClient = jest.mocked(createClient);
const mockBackend = jest.mocked(getDataBackend);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const mockRead = jest.mocked(readStandaloneSieges);
const mockMutate = jest.mocked(mutateStandaloneSiege);
const groupId = '11111111-1111-4111-8111-111111111111';
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const request = (url = `http://localhost/api/group/sieges?group_id=${groupId}`, body: unknown = {}) => ({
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

it('uses signed PostgreSQL identity for siege reads and mutations', async () => {
  mockRead.mockResolvedValue([]);
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);
  expect((await POST(request('http://localhost/api/group/sieges', { action: 'withdraw', group_id: groupId }))).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', { action: 'withdraw', group_id: groupId });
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
  expect((await GET(request('http://localhost/api/group/sieges'))).status).toBe(400);
  const malformed = request();
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
});

it('reads legacy siege events through the API with effective permissions', async () => {
  mockBackend.mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  mockPermissions.mockResolvedValue({
    groupId,
    userId: 'signed-user',
    role: 'member',
    permissions: ['siege_view_rosters'],
  });
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    order: jest.fn(),
    then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
      Promise.resolve({ data: [{ id: 'legacy-siege', siege_roster: [] }], error: null }).then(resolve),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.order.mockReturnValue(query);
  mockCreateClient.mockReturnValue({ from: jest.fn().mockReturnValue(query) } as never);

  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ sieges: [{ id: 'legacy-siege', siege_roster: [] }] });
  expect(mockPermissions).toHaveBeenCalledWith(groupId, ['signed-user']);
  expect(mockRead).not.toHaveBeenCalled();
});

it('denies legacy siege mutations when the effective permission is missing', async () => {
  mockBackend.mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  mockPermissions.mockResolvedValue({
    groupId,
    userId: 'signed-user',
    role: 'member',
    permissions: ['siege_view_rosters'],
  });
  const response = await POST(request('http://localhost/api/group/sieges', {
    action: 'create_siege',
    group_id: groupId,
    siege: { title: 'Siege', siege_type: 'castle_attack', target_name: 'Keep', starts_at: '2026-12-01T12:00:00Z' },
  }));
  expect(response.status).toBe(403);
  expect(mockMutate).not.toHaveBeenCalled();
});
