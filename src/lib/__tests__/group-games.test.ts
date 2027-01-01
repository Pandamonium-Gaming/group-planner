import * as groupGames from '@/lib/group-games';

const fetchMock = jest.fn();
beforeEach(() => {
  global.fetch = fetchMock;
  fetchMock.mockReset();
});

it('deleteGameForGroup sends deletion through the shared API client', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
  await expect(groupGames.deleteGameForGroup('g1', 'aoc', 'Ashes of Creation')).resolves.toEqual({ ok: true });
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/group/games');
  expect(options).toEqual(expect.objectContaining({
    method: 'DELETE',
    credentials: 'include',
    body: JSON.stringify({ groupId: 'g1', gameSlug: 'aoc', confirmName: 'Ashes of Creation' }),
  }));
  expect(new Headers(options.headers).get('Content-Type')).toBe('application/json');
});

it('does not export removeGameFromGroup (home-page remove button is gone)', () => {
  expect('removeGameFromGroup' in groupGames).toBe(false);
});

it('deleteGameForGroup preserves server error codes and handles unavailable responses', async () => {
  fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: 'x', code: 'game_not_archived' }) });
  await expect(groupGames.deleteGameForGroup('g1', 'aoc', 'n')).resolves.toEqual({ ok: false, code: 'game_not_archived' });
  fetchMock.mockResolvedValue({ ok: false, json: async () => { throw new Error('bad json'); } });
  await expect(groupGames.deleteGameForGroup('g1', 'aoc', 'n')).resolves.toEqual({ ok: false, code: null });
  fetchMock.mockRejectedValue(new Error('network'));
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await expect(groupGames.deleteGameForGroup('g1', 'aoc', 'n')).resolves.toEqual({ ok: false, code: null });
  expect(errorLog).toHaveBeenCalled();
  errorLog.mockRestore();
});
