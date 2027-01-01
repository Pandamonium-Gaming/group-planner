/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST, DELETE, PATCH } from '../route';
import { MemberRequestError, mutateStandaloneGroupGame, readStandaloneGroupGames } from '@/server/groups/member-service';
import { deleteStandaloneGroupGame, GameDeletionError } from '@/server/groups/game-service';
import { webhookSession } from '@/server/discord';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/discord', () => ({ webhookSession: jest.fn() }));
jest.mock('@/server/groups/member-service', () => ({
  ...jest.requireActual('@/server/groups/member-request'),
  readStandaloneGroupGames: jest.fn(), mutateStandaloneGroupGame: jest.fn(),
}));
jest.mock('@/server/groups/game-service', () => ({
  ...jest.requireActual('@/server/groups/game-service'), deleteStandaloneGroupGame: jest.fn(),
}));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneGroupGames);
const mockMutate = jest.mocked(mutateStandaloneGroupGame);
const mockDelete = jest.mocked(deleteStandaloneGroupGame);
const originalBackend = process.env.APP_DATA_BACKEND;
const request = { url: 'http://localhost/api/group/games?group_id=group-1',
  json: async () => ({ groupId: 'group-1', gameSlug: 'wowforever', archived: true, confirmName: 'WoW Forever', userId: 'forged' }) } as NextRequest;

beforeEach(() => {
  jest.resetAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  jest.restoreAllMocks();
});

it('reads game configuration with the signed identity and no remote session', async () => {
  mockRead.mockResolvedValue([{ game_slug: 'wowforever', archived: false }]);
  expect((await GET(request)).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', 'group-1');
  expect(webhookSession).not.toHaveBeenCalled();
});

it('reports unauthenticated, denied and failed lookups without a remote fallback', async () => {
  auth.mockResolvedValue(null);
  expect((await GET(request)).status).toBe(401);
  expect((await DELETE(request)).status).toBe(401);
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  mockRead.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await GET(request)).status).toBe(403);
  mockRead.mockRejectedValue(new Error('Database failure'));
  expect((await GET(request)).status).toBe(500);
  expect(webhookSession).not.toHaveBeenCalled();
});

it('routes configuration and permanent deletion through standalone services', async () => {
  mockMutate.mockResolvedValue({ success: true });
  mockDelete.mockResolvedValue({ success: true });
  expect((await POST(request)).status).toBe(200);
  expect((await DELETE(request)).status).toBe(200);
  expect((await PATCH(request)).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', 'group-1', 'wowforever', 'add');
  expect(mockMutate).toHaveBeenCalledWith('signed-user', 'group-1', 'wowforever', 'archive');
  expect(mockDelete).toHaveBeenCalledWith('signed-user', 'group-1', 'wowforever', 'WoW Forever');
  expect(webhookSession).not.toHaveBeenCalled();
});

it.each([
  ['game_forbidden', 403], ['game_not_found', 404], ['game_not_archived', 409],
  ['game_confirmation', 400], ['game_last', 409],
] as const)('preserves stable deletion code %s', async (code, status) => {
  mockDelete.mockRejectedValue(new GameDeletionError(code, status));
  const result = await DELETE(request);
  expect(result.status).toBe(status);
  expect(await result.json()).toMatchObject({ code });
});

it('rejects malformed deletion input and hides unexpected database failures', async () => {
  jest.spyOn(request, 'json').mockRejectedValueOnce(new SyntaxError('Bad JSON'));
  expect((await DELETE(request)).status).toBe(400);
  mockDelete.mockRejectedValue(new Error('private database detail'));
  const result = await DELETE(request);
  expect(result.status).toBe(500);
  expect(await result.json()).toMatchObject({ code: 'game_delete' });
  expect(JSON.stringify(await result.json())).not.toContain('private database detail');
  expect(webhookSession).not.toHaveBeenCalled();
});
