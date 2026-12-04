/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '../[groupId]/permissions/route';
import { getRequestUser } from '@/server/auth/request-user';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { createClient } from '@supabase/supabase-js';
import { getDataBackend } from '@/server/data/backend';

jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn(() => 'postgres') }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const originalEnvironment = { ...process.env };
const context = { params: Promise.resolve({ groupId: 'group-1' }) };
const mockGetRequestUser = jest.mocked(getRequestUser);
function request() {
  return new NextRequest('http://localhost/api/groups/group-1/permissions', {
    headers: { authorization: 'Bearer untrusted-legacy-token' },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  jest.mocked(getDataBackend).mockReturnValue('postgres');
  // Even stale remote credentials must never cause a fallback in standalone mode.
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key';
  mockGetRequestUser.mockResolvedValue({
    id: 'local-user', discordId: '123456789012345678',
    displayName: null, discordUsername: null, discordAvatar: null,
  });
});
afterEach(() => { process.env = { ...originalEnvironment }; });

it('checks only the verified application account, not remote Discord profile candidates', async () => {
  jest.mocked(getGroupPermissionsSnapshot).mockResolvedValue({
    groupId: 'group-1', userId: 'local-user', role: 'trial', permissions: ['characters_create'],
  });
  const response = await GET(request(), context);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ role: 'trial', userId: 'local-user' });
  expect(getGroupPermissionsSnapshot).toHaveBeenCalledWith('group-1', ['local-user']);
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects a legacy bearer token when no standalone session exists', async () => {
  mockGetRequestUser.mockResolvedValue(null);
  expect((await GET(request(), context)).status).toBe(401);
  expect(createClient).not.toHaveBeenCalled();
  expect(getGroupPermissionsSnapshot).not.toHaveBeenCalled();
});

it('denies a signed account without group membership', async () => {
  mockGetRequestUser.mockResolvedValue({
    id: 'outsider', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
  });
  jest.mocked(getGroupPermissionsSnapshot).mockResolvedValue(null);
  expect((await GET(request(), context)).status).toBe(403);
  expect(createClient).not.toHaveBeenCalled();
});
