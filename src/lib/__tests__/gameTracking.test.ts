import { addUserGame } from '../gameTracking';
import { getClientAuthStack } from '../authStack';
import { supabase } from '../supabase';

jest.mock('../authStack', () => ({ getClientAuthStack: jest.fn() }));
jest.mock('../supabase', () => ({
  supabase: { from: jest.fn() },
}));

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn().mockResolvedValue({ ok: true }) as never;
});

it('uses the authenticated app API for standalone game tracking', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v2');
  await addUserGame('ignored-client-user', 'wowforever');
  expect(global.fetch).toHaveBeenCalledWith('/api/me/games', expect.objectContaining({
    method: 'POST',
    credentials: 'include',
    body: JSON.stringify({ game: 'wowforever' }),
  }));
  expect(supabase.from).not.toHaveBeenCalled();
});

it('retains the Supabase upsert for v1', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  const upsert = jest.fn().mockResolvedValue({ error: null });
  jest.mocked(supabase.from).mockReturnValue({ upsert } as never);
  await addUserGame('legacy-user', 'aoc');
  expect(upsert).toHaveBeenCalledWith({ user_id: 'legacy-user', game: 'aoc' }, { onConflict: 'user_id,game' });
  expect(global.fetch).not.toHaveBeenCalled();
});

it('surfaces API write failures without falling back to Supabase', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v2');
  global.fetch = jest.fn().mockResolvedValue({
    ok: false, status: 500, json: async () => ({ error: 'Failed to track selected game' }),
  }) as never;
  await expect(addUserGame('ignored-client-user', 'aoc')).rejects.toThrow('Failed to track selected game');
  expect(supabase.from).not.toHaveBeenCalled();
});
