import { addGameToGroup, archiveGameForGroup, deleteGameForGroup, getGroupGames, getGroupGamesWithStatus, isGameArchived, unarchiveGameForGroup } from '../group-games';
import { supabase } from '../supabase';

jest.mock('../authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('../supabase', () => ({ supabase: { from: jest.fn() } }));

const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => { jest.resetAllMocks(); global.fetch = mockFetch; });
afterEach(() => { global.fetch = originalFetch; });

it('uses the shared game status API for reads and archived filtering', async () => {
  const games = [{ game_slug: 'aoc', archived: true }, { game_slug: 'wowforever', archived: false }];
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ games }) });
  expect(await getGroupGames('group-1')).toEqual(['wowforever']);
  expect(await getGroupGames('group-1', true)).toEqual(['aoc', 'wowforever']);
  expect(await getGroupGamesWithStatus('group-1')).toEqual(games);
  expect(await isGameArchived('group-1', 'aoc')).toBe(true);
  expect(await isGameArchived('group-1', 'wowforever')).toBe(false);
  expect(supabase.from).not.toHaveBeenCalled();
});

it('surfaces errors and malformed data without falling back or reporting an empty configuration', async () => {
  mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'Game API unavailable' }) });
  await expect(getGroupGames('group-1')).rejects.toThrow('Game API unavailable');
  await expect(isGameArchived('group-1', 'aoc')).rejects.toThrow('Game API unavailable');
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
  await expect(getGroupGamesWithStatus('group-1')).rejects.toThrow('Invalid group games API response');
  expect(supabase.from).not.toHaveBeenCalled();
});

it('uses only APIs for adding and archiving games', async () => {
  mockFetch.mockResolvedValue({ ok: true });
  expect(await addGameToGroup('group-1', 'aoc')).toBe(true);
  expect(await archiveGameForGroup('group-1', 'aoc')).toBe(true);
  expect(await unarchiveGameForGroup('group-1', 'aoc')).toBe(true);
  expect(mockFetch.mock.calls.map(([, options]) => options.method)).toEqual(['POST', 'PATCH', 'PATCH']);
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mockFetch.mockResolvedValue({ ok: false, status: 403 });
    expect(await addGameToGroup('group-1', 'aoc')).toBe(false);
    expect(errorLog).toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
  } finally { errorLog.mockRestore(); }
});

it('sends confirmed permanent deletion through the v2 cookie session without remote authentication', async () => {
  mockFetch.mockResolvedValue({ ok: true });
  expect(await deleteGameForGroup('group-1', 'starcitizen', 'Star Citizen')).toEqual({ ok: true });
  const [url, options] = mockFetch.mock.calls[0];
  expect(url).toBe('/api/group/games');
  expect(options).toEqual(expect.objectContaining({
    method: 'DELETE', credentials: 'include',
    body: JSON.stringify({ groupId: 'group-1', gameSlug: 'starcitizen', confirmName: 'Star Citizen' }),
  }));
  expect(new Headers(options.headers).get('Content-Type')).toBe('application/json');
  expect(supabase.from).not.toHaveBeenCalled();
});
