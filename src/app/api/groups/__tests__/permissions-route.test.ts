import { GET } from '../[groupId]/permissions/route';
import { getRequestUser } from '@/server/auth/request-user';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { createClient } from '@supabase/supabase-js';

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({
  getGroupPermissionsSnapshot: jest.fn(),
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const mockRequestUser = jest.mocked(getRequestUser);
const mockSnapshot = jest.mocked(getGroupPermissionsSnapshot);
const mockCreateClient = jest.mocked(createClient);
const request = {
  headers: { get: () => null },
} as never;
const context = { params: Promise.resolve({ groupId: 'group-1' }) };
const originalEnvironment = { ...process.env };

describe('GET /api/groups/[groupId]/permissions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.APP_DATA_BACKEND = 'postgres';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
    mockRequestUser.mockResolvedValue({
      id: 'user-1',
      discordId: null,
      displayName: null,
      discordUsername: null,
      discordAvatar: null,
    });

  });

  afterEach(() => {
    process.env = { ...originalEnvironment };
  });

  it('returns 401 when the configured auth stack cannot resolve a user', async () => {
    mockRequestUser.mockResolvedValue(null);

    const response = await GET(request, context);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(mockSnapshot).not.toHaveBeenCalled();
  });

  it('returns 403 when the verified user is not a group member', async () => {
    mockSnapshot.mockResolvedValue(null);

    const response = await GET(request, context);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Forbidden' });
    expect(mockSnapshot).toHaveBeenCalledWith('group-1', ['user-1']);
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it('returns the effective permission snapshot for the verified user', async () => {
    mockSnapshot.mockResolvedValue({
      groupId: 'group-1',
      userId: 'user-1',
      role: 'officer',
      permissions: ['events_create', 'settings_edit_roles'],
    });

    const response = await GET(request, context);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      groupId: 'group-1',
      userId: 'user-1',
      role: 'officer',
      permissions: ['events_create', 'settings_edit_roles'],
    });
  });

  it('includes linked legacy Supabase accounts for a verified Discord identity', async () => {
    process.env.APP_DATA_BACKEND = 'supabase';
    mockRequestUser.mockResolvedValue({
      id: 'authjs-user',
      discordId: 'discord-1',
      displayName: null,
      discordUsername: null,
      discordAvatar: null,
    });
    const query = { select: jest.fn(), eq: jest.fn() };
    query.select.mockReturnValue(query);
    query.eq.mockResolvedValue({ data: [{ id: 'legacy-user' }], error: null });
    mockCreateClient.mockReturnValue({ from: jest.fn(() => query) } as never);
    mockSnapshot.mockResolvedValue({
      groupId: 'group-1',
      userId: 'legacy-user',
      role: 'member',
      permissions: ['events_read'],
    });

    const response = await GET(request, context);

    expect(response.status).toBe(200);
    expect(mockRequestUser).toHaveBeenCalled();
    expect(mockCreateClient).toHaveBeenCalled();
    expect(query.eq).toHaveBeenCalledWith('discord_id', 'discord-1');
    expect(mockSnapshot).toHaveBeenCalledWith('group-1', ['authjs-user', 'legacy-user']);
  });

  it('surfaces linked-account lookup failures instead of silently dropping identities', async () => {
    process.env.APP_DATA_BACKEND = 'supabase';
    mockRequestUser.mockResolvedValue({
      id: 'authjs-user',
      discordId: 'discord-1',
      displayName: null,
      discordUsername: null,
      discordAvatar: null,
    });
    const query = { select: jest.fn(), eq: jest.fn() };
    query.select.mockReturnValue(query);
    query.eq.mockResolvedValue({ data: null, error: { message: 'lookup failed' } });
    mockCreateClient.mockReturnValue({ from: jest.fn(() => query) } as never);

    const response = await GET(request, context);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to resolve linked group accounts: lookup failed' });
    expect(mockSnapshot).not.toHaveBeenCalled();
  });
});
