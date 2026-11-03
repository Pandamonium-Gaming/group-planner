import { addGameToGroup, archiveGameForGroup, getGroupGames, getGroupGamesWithStatus, isGameArchived, removeGameFromGroup, unarchiveGameForGroup } from '../group-games';
import { supabase } from '../supabase';

jest.mock('../authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('../supabase', () => ({ supabase: { from: jest.fn() } }));

const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
});
afterEach(() => { global.fetch = originalFetch; });

it('uses the game status API for v2 reads and archived filtering', async () => {
  const games = [{ game_slug: 'aoc', archived: true }, { game_slug: 'wowforever', archived: false }];
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ games }) });
  expect(await getGroupGames('group-1')).toEqual(['wowforever']);
  expect(await getGroupGames('group-1', true)).toEqual(['aoc', 'wowforever']);
  expect(await getGroupGamesWithStatus('group-1')).toEqual(games);
  expect(await isGameArchived('group-1', 'aoc')).toBe(true);
  expect(await isGameArchived('group-1', 'wowforever')).toBe(false);
  expect(supabase.from).not.toHaveBeenCalled();
});

it('surfaces API errors and malformed data without falling back or reporting an empty configuration', async () => {
  mockFetch.mockResolvedValue({ ok: false, status: 500 });
  await expect(getGroupGames('group-1')).rejects.toThrow('500');
  await expect(isGameArchived('group-1', 'aoc')).rejects.toThrow('500');
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
  await expect(getGroupGamesWithStatus('group-1')).rejects.toThrow('Invalid group games API response');
  expect(supabase.from).not.toHaveBeenCalled();
});

it('uses only the API for adding, removing and archiving games', async () => {
  mockFetch.mockResolvedValue({ ok: true });
  expect(await addGameToGroup('group-1', 'aoc')).toBe(true);
  expect(await removeGameFromGroup('group-1', 'aoc')).toBe(true);
  expect(await archiveGameForGroup('group-1', 'aoc')).toBe(true);
  expect(await unarchiveGameForGroup('group-1', 'aoc')).toBe(true);
  expect(mockFetch.mock.calls.map(([, options]) => options.method)).toEqual(['POST', 'DELETE', 'PATCH', 'PATCH']);
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mockFetch.mockResolvedValue({ ok: false, status: 403 });
    expect(await addGameToGroup('group-1', 'aoc')).toBe(false);
    expect(errorLog).toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
  } finally { errorLog.mockRestore(); }
});
