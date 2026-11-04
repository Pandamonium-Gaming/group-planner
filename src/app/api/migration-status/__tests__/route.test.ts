/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '../route';
import { auth } from '@/auth';
import { getPrisma } from '@/server/data/prisma';
import { createClient } from '@supabase/supabase-js';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const mockFindFirst = jest.fn();
const mockFindMany = jest.fn();
const mockSelect = jest.fn();
const mockFrom = jest.fn();
const originalBackend = process.env.APP_DATA_BACKEND;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  jest.mocked(auth).mockResolvedValue({ user: { id: 'admin-user' }, expires: '2099-01-01' });
  jest.mocked(getPrisma).mockReturnValue({
    group_members: { findFirst: mockFindFirst },
    migration_history: { findMany: mockFindMany },
  } as never);
  mockFindFirst.mockResolvedValue({ id: 'membership-id' });
  mockFindMany.mockResolvedValue([{ filename: '000_baseline.sql' }]);
  const query = { select: mockSelect };
  mockSelect.mockResolvedValue({ data: [], error: null });
  mockFrom.mockReturnValue(query);
  jest.mocked(createClient).mockReturnValue({ from: mockFrom } as never);
});

afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
});

const request = () => new NextRequest('http://localhost/api/migration-status');

it('requires a signed-in admin and reads standalone migration history without Supabase', async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  const body = await response.json() as { unapplied: string[] };
  expect(body.unapplied).not.toContain('000_baseline.sql');
  expect(mockFindFirst).toHaveBeenCalledWith({
    where: { user_id: 'admin-user', OR: [{ role: 'admin' }, { is_creator: true }] },
    select: { id: true },
  });
  expect(mockFindMany).toHaveBeenCalledWith({ select: { filename: true } });
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects anonymous users and non-admins before reading migration history', async () => {
  jest.mocked(auth).mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  jest.mocked(auth).mockResolvedValue({ user: { id: 'member-user' }, expires: '2099-01-01' });
  mockFindFirst.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(403);
  expect(mockFindMany).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('preserves the legacy Supabase migration-history read', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(mockFrom).toHaveBeenCalledWith('migration_history');
  expect(mockSelect).toHaveBeenCalledWith('filename');
  expect(getPrisma).not.toHaveBeenCalled();
});
