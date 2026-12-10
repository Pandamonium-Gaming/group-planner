import { act, renderHook, waitFor } from '@testing-library/react';
import { useLootSystem } from '../useLootSystem';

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
  global.fetch = jest.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(init?.method === 'POST'
      ? response({ lootSystem: system, success: true })
      : response(readPayload)));
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

it('loads and runs loot, DKP and distribution operations through the authenticated API', async () => {
  const { result } = renderHook(() => useLootSystem('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.lootSystem).toEqual(system);

  await act(async () => {
    await result.current.createSystem({ name: 'Raid DKP', system_type: 'dkp' });
    await result.current.updateSystem({ description: 'Updated rules' });
    await result.current.awardPoints({ character_id: 'character-1', amount: 10, reason: 'Attendance' });
    await result.current.deductPoints({ character_id: 'character-1', amount: 2, reason: 'Loot cost' });
    await result.current.awardBulkPoints(['character-1', 'character-2'], 5, 'Raid clear');
    await result.current.recordLoot({ item_name: 'Sword', item_rarity: 'epic' });
    await result.current.distributeLoot('loot-1', 'character-1', 4);
  });

  const requests = jest.mocked(global.fetch).mock.calls;
  const mutations = requests.filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)) as { action: string });
  expect(mutations.map(({ action }) => action)).toEqual([
    'create_system', 'update_system', 'award_points', 'deduct_points',
    'award_bulk_points', 'record_loot', 'distribute_loot',
  ]);
  expect(requests[0][0]).toBe('/api/group/loot?group_id=group-1');
});

it('reports API errors without retrying against another data client', async () => {
  const fetchMock = jest.fn()
    .mockResolvedValueOnce(response(readPayload))
    .mockResolvedValueOnce(response({ error: 'Insufficient DKP points' }, false, 400));
  global.fetch = fetchMock;
  const { result } = renderHook(() => useLootSystem('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  await expect(result.current.deductPoints({ character_id: 'character-1', amount: 5, reason: 'Loot cost' }))
    .rejects.toThrow('Insufficient DKP points');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
