/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getPrisma } from '@/server/data/prisma';

jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));

const mockUpsert = jest.fn();
const mockFindMany = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getRequestUser).mockResolvedValue({
    id: 'signed-in-user',
    discordId: null,
    displayName: null,
    discordUsername: null,
    discordAvatar: null,
  });
  jest.mocked(getDataBackend).mockReturnValue('postgres');
  jest.mocked(getPrisma).mockReturnValue({
    user_games: { upsert: mockUpsert, findMany: mockFindMany },
  } as never);
  mockUpsert.mockResolvedValue({});
  mockFindMany.mockResolvedValue([{ game: 'wowforever' }]);
});

function request(body: unknown) {
  return new NextRequest('http://localhost/api/me/games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

it('lists tracked games for the authenticated account', async () => {
  const response = await GET(new NextRequest('http://localhost/api/me/games'));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ games: ['wowforever'] });
  expect(mockFindMany).toHaveBeenCalledWith({
    where: { user_id: 'signed-in-user' },
    select: { game: true },
  });
});

it('tracks a supported game for the authenticated account idempotently', async () => {
  const response = await POST(request({ game: 'wowforever' }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(mockUpsert).toHaveBeenCalledWith({
    where: { user_id_game: { user_id: 'signed-in-user', game: 'wowforever' } },
    create: { user_id: 'signed-in-user', game: 'wowforever' },
    update: {},
  });
});

it('rejects anonymous users and does not trust a submitted user id', async () => {
  jest.mocked(getRequestUser).mockResolvedValue(null);
  expect((await POST(request({ game: 'aoc' }))).status).toBe(401);
  jest.mocked(getRequestUser).mockResolvedValue({
    id: 'signed-in-user',
    discordId: null,
    displayName: null,
    discordUsername: null,
    discordAvatar: null,
  });
  expect((await POST(request({ user_id: 'another-user', game: 'aoc' }))).status).toBe(400);
  expect(mockUpsert).not.toHaveBeenCalled();
});

it.each([{}, { game: 'unknown-game' }, { game: 42 }, null])('rejects invalid game payloads: %j', async body => {
  expect((await POST(request(body))).status).toBe(400);
  expect(mockUpsert).not.toHaveBeenCalled();
});

it('does not access Supabase when PostgreSQL persistence fails', async () => {
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockUpsert.mockRejectedValueOnce(new Error('Database unavailable'));
  try {
    const response = await POST(request({ game: 'aoc' }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to track selected game' });
  } finally {
    errorSpy.mockRestore();
  }
});
