/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '../route';
import { getRequestUser } from '@/server/auth/request-user';
import { getPrisma } from '@/server/data/prisma';
import { createClient } from '@supabase/supabase-js';

jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const mockFindFirst = jest.fn();
const mockQueryRaw = jest.fn();
const mockFrom = jest.fn();
const mockSelect = jest.fn();
const mockEq = jest.fn();
const mockIn = jest.fn();
const mockOr = jest.fn();
const mockLimit = jest.fn();
const originalEnv = {
  backend: process.env.APP_DATA_BACKEND,
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
};

const query = {
  select: mockSelect,
  eq: mockEq,
  in: mockIn,
  or: mockOr,
  limit: mockLimit,
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
  jest.mocked(getRequestUser).mockResolvedValue({
    id: 'admin-user', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
  });
  jest.mocked(getPrisma).mockReturnValue({
    group_members: { findFirst: mockFindFirst },
    $queryRaw: mockQueryRaw,
  } as never);
  mockFindFirst.mockResolvedValue({ id: 'membership-id' });
  mockQueryRaw.mockResolvedValue([{ migration_name: '20261103000100_public_baseline' }]);
  mockFrom.mockImplementation((table: string) => {
    if (table === 'migration_history') {
      return { select: jest.fn().mockResolvedValue({ data: [{ filename: '000_baseline.sql' }], error: null }) };
    }
    return query;
  });
  mockSelect.mockReturnValue(query);
  mockIn.mockReturnValue(query);
  mockEq.mockResolvedValue({ data: [{ id: 'legacy-linked-user' }], error: null });
  mockOr.mockReturnValue(query);
  mockLimit.mockResolvedValue({ data: [{ id: 'membership-id' }], error: null });
  jest.mocked(createClient).mockReturnValue({ from: mockFrom } as never);
});

afterAll(() => {
  if (originalEnv.backend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalEnv.backend;
  if (originalEnv.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalEnv.url;
  if (originalEnv.serviceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalEnv.serviceRoleKey;
});

const request = () => new NextRequest('http://localhost/api/migration-status');

it('requires a signed-in admin and reads Prisma migration history without Supabase', async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  const body = await response.json() as { unapplied: string[] };
  expect(body.unapplied).not.toContain('20261103000100_public_baseline');
  expect(body.unapplied).toContain('20261103001500_restore_webhook_game_guard');
  expect(body.unapplied).not.toContain('028_server_atomic_bank_operations.sql');
  expect(mockFindFirst).toHaveBeenCalledWith({
    where: { user_id: 'admin-user', OR: [{ role: 'admin' }, { is_creator: true }] },
    select: { id: true },
  });
  expect(mockQueryRaw).toHaveBeenCalledTimes(1);
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects anonymous users and non-admins before reading migration history', async () => {
  jest.mocked(getRequestUser).mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect(getPrisma).not.toHaveBeenCalled();

  jest.mocked(getRequestUser).mockResolvedValue({
    id: 'member-user', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
  });
  mockFindFirst.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(403);
  expect(mockQueryRaw).not.toHaveBeenCalled();
});

it('authorizes legacy admins before reading Supabase migration history', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect((await response.json()).unapplied).toContain('028_server_atomic_bank_operations.sql');
  expect(mockFrom).toHaveBeenCalledWith('group_members');
  expect(mockIn).toHaveBeenCalledWith('user_id', ['admin-user']);
  expect(mockOr).toHaveBeenCalledWith('role.eq.admin,is_creator.eq.true');
  expect(mockFrom).toHaveBeenCalledWith('migration_history');
  expect(getPrisma).not.toHaveBeenCalled();
});

it('checks linked legacy account IDs for Auth.js administrators', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  jest.mocked(getRequestUser).mockResolvedValue({
    id: 'authjs-user', discordId: 'discord-1', displayName: null, discordUsername: null, discordAvatar: null,
  });
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(mockFrom).toHaveBeenNthCalledWith(1, 'users');
  expect(mockEq).toHaveBeenCalledWith('discord_id', 'discord-1');
  expect(mockIn).toHaveBeenCalledWith('user_id', ['authjs-user', 'legacy-linked-user']);
});

it('denies legacy non-admins before reading migration history', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  mockLimit.mockResolvedValue({ data: [], error: null });
  const response = await GET(request());
  expect(response.status).toBe(403);
  expect(mockFrom).toHaveBeenCalledTimes(1);
  expect(mockFrom).toHaveBeenCalledWith('group_members');
});
