import { act, renderHook, waitFor } from '@testing-library/react';
import { useLootSystem } from '../useLootSystem';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/supabase', () => ({
  supabase: { from: jest.fn(), auth: { getUser: jest.fn() } },
}));

const originalStack = process.env.NEXT_PUBLIC_AUTH_STACK;
const originalFetch = global.fetch;
const system = {
  id: 'loot-system-1', group_id: 'group-1', name: 'Raid DKP', system_type: 'dkp',
  is_active: true, starting_points: 0, decay_enabled: false, decay_rate: 0,
};
const readPayload = { lootSystem: system, leaderboard: [], lootHistory: [] };
const response = (payload: unknown, ok = true, status = 200) => ({
  ok, status, json: async () => payload,
}) as Response;

beforeEach(() => {
  process.env.NEXT_PUBLIC_AUTH_STACK = 'v2';
  global.fetch = jest.fn().mockResolvedValue(response(readPayload));
  jest.clearAllMocks();
});
afterEach(() => {
  if (originalStack === undefined) delete process.env.NEXT_PUBLIC_AUTH_STACK;
  else process.env.NEXT_PUBLIC_AUTH_STACK = originalStack;
  global.fetch = originalFetch;
});

it('loads and awards DKP through the signed API without using Supabase', async () => {
  const { result } = renderHook(() => useLootSystem('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.lootSystem).toEqual(system);

  await act(async () => {
    await result.current.awardPoints({ character_id: 'character-1', amount: 10, reason: 'Raid attendance' });
  });

  expect(global.fetch).toHaveBeenCalledWith('/api/group/loot?group_id=group-1', expect.objectContaining({
    credentials: 'include', cache: 'no-store',
  }));
  expect(global.fetch).toHaveBeenCalledWith('/api/group/loot', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({
      action: 'award_points', group_id: 'group-1',
      adjustment: { character_id: 'character-1', amount: 10, reason: 'Raid attendance' },
    }),
  }));
  expect(supabase.from).not.toHaveBeenCalled();
});

it('surfaces API errors without retrying against Supabase', async () => {
  const fetchMock = jest.fn()
    .mockResolvedValueOnce(response(readPayload))
    .mockResolvedValueOnce(response({ error: 'Insufficient DKP points' }, false, 400));
  global.fetch = fetchMock;
  const { result } = renderHook(() => useLootSystem('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  await expect(result.current.deductPoints({ character_id: 'character-1', amount: 5, reason: 'Loot cost' }))
    .rejects.toThrow('Insufficient DKP points');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(supabase.from).not.toHaveBeenCalled();
});
