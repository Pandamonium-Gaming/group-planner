import { addUserGame, getUserGames, getUserGroupsForGame } from '../gameTracking';
import { apiFetch } from '../apiFetch';

jest.mock('../apiFetch', () => ({ apiFetch: jest.fn() }));

function response(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as Response;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(apiFetch).mockResolvedValue(response({ success: true }));
});

it('tracks a game through the authenticated app API without accepting a client user id', async () => {
  await addUserGame('wowforever');
  expect(apiFetch).toHaveBeenCalledWith('/api/me/games', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ game: 'wowforever' }),
  }));
});

it('loads tracked games through the authenticated app API', async () => {
  jest.mocked(apiFetch).mockResolvedValueOnce(response({ games: ['wowforever'] }));
  await expect(getUserGames()).resolves.toEqual(['wowforever']);
  expect(apiFetch).toHaveBeenCalledWith('/api/me/games');
});

it('loads approved groups through the API and filters them by game', async () => {
  jest.mocked(apiFetch).mockResolvedValueOnce(response({
    groups: [
      { id: 'group-1', game: 'wowforever' },
      { id: 'group-2', game: 'aoc' },
    ],
  }));
  await expect(getUserGroupsForGame('wowforever')).resolves.toEqual([
    { id: 'group-1', game: 'wowforever' },
  ]);
  expect(apiFetch).toHaveBeenCalledWith('/api/groups/mine');
});

it('surfaces API failures instead of returning empty results', async () => {
  jest.mocked(apiFetch).mockResolvedValue(response({ error: 'API unavailable' }, 500));
  await expect(addUserGame('aoc')).rejects.toThrow('API unavailable');
  await expect(getUserGames()).rejects.toThrow('API unavailable');
  await expect(getUserGroupsForGame('aoc')).rejects.toThrow('API unavailable');
});
