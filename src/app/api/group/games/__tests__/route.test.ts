import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST, DELETE, PATCH } from '../route';
import { MemberRequestError, mutateStandaloneGroupGame, readStandaloneGroupGames } from '@/server/groups/member-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/member-service', () => ({
  MemberRequestError: class extends Error {
    constructor(public status: number, message: string) { super(message); }
  },
  readStandaloneGroupGames: jest.fn(),
  mutateStandaloneGroupGame: jest.fn(),
  memberObject: (value: unknown) => value,
}));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneGroupGames);
const mockMutate = jest.mocked(mutateStandaloneGroupGame);
const originalBackend = process.env.APP_DATA_BACKEND;
const request = { url: 'http://localhost/api/group/games?group_id=group-1',
  json: async () => ({ groupId: 'group-1', gameSlug: 'wowforever', archived: true }) } as NextRequest;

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

it('reads game configuration with the signed identity and no Supabase client', async () => {
  mockRead.mockResolvedValue([{ game_slug: 'wowforever', archived: false }]);
  const result = await GET(request);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ games: [{ game_slug: 'wowforever', archived: false }] });
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1');
  expect(createClient).not.toHaveBeenCalled();
});

it('reports unauthenticated, denied and failed lookups without a remote fallback', async () => {
  auth.mockResolvedValue(null);
  expect((await GET(request)).status).toBe(401);
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  mockRead.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await GET(request)).status).toBe(403);
  mockRead.mockRejectedValue(new Error('Database failure'));
  expect((await GET(request)).status).toBe(500);
  expect(createClient).not.toHaveBeenCalled();
});

it('routes configuration writes through the signed PostgreSQL service without touching Supabase', async () => {
  mockMutate.mockResolvedValue({ success: true });
  expect((await POST(request)).status).toBe(200);
  expect((await DELETE(request)).status).toBe(200);
  expect((await PATCH(request)).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', 'group-1', 'wowforever', 'add');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', 'group-1', 'wowforever', 'remove');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', 'group-1', 'wowforever', 'archive');
  mockMutate.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await POST(request)).status).toBe(403);
  expect(createClient).not.toHaveBeenCalled();
});
