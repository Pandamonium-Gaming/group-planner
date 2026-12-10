import { act, renderHook, waitFor } from '@testing-library/react';
import { useGuildBank } from '../useGuildBank';

const originalFetch = global.fetch;
const bank = {
  id: 'bank-1', group_id: 'group-1', game_slug: 'wowforever', name: 'Treasury', gold_balance: 0,
  deposit_min_role: 'member', withdraw_min_role: 'officer',
};
const readPayload = {
  bank, inventory: [], transactions: [], requests: [],
  resourceCatalog: [{ id: 'resource-1', name: 'Ore', category: 'material' }],
};
const response = (payload: unknown, ok = true, status = 200) => ({
  ok, status, json: async () => payload,
}) as Response;

beforeEach(() => {
  global.fetch = jest.fn().mockImplementation((_input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(init?.method === 'POST'
      ? response({ bank, success: true })
      : response(readPayload)));
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

it('scopes every guild-bank operation to the selected game through the authenticated API', async () => {
  const { result } = renderHook(() => useGuildBank('group-1', 'wowforever'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.bank).toEqual(bank);
  expect(result.current.searchResources('ore')).toHaveLength(1);

  await act(async () => {
    await result.current.initializeBank();
    await result.current.updateBankSettings({ name: 'Updated treasury' });
    await result.current.deposit({ resource_id: 'resource-1', quantity: 3 });
    await result.current.withdraw({ resource_id: 'resource-1', quantity: 1 });
    await result.current.adjustGold(123456, 'Found');
    await result.current.createRequest({ resource_id: 'resource-1', quantity: 2 });
    await result.current.approveRequest('request-1');
    await result.current.denyRequest('request-2');
    await result.current.fulfillRequest('request-3');
  });

  const requests = jest.mocked(global.fetch).mock.calls;
  const mutations = requests.filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)) as { action: string; game_slug: string; amount?: number });
  expect(mutations.map(({ action }) => action)).toEqual([
    'initialize_bank', 'update_settings', 'deposit', 'withdraw', 'adjust_gold',
    'create_request', 'approve_request', 'deny_request', 'fulfill_request',
  ]);
  expect(mutations.every(({ game_slug }) => game_slug === 'wowforever')).toBe(true);
  expect(mutations.find(({ action }) => action === 'adjust_gold')?.amount).toBe(123456);
  expect(requests[0][0]).toBe('/api/group/bank?group_id=group-1&game_slug=wowforever');
});

it('defaults to Ashes and rejects invalid currency adjustments without sending them', async () => {
  const { result } = renderHook(() => useGuildBank('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(jest.mocked(global.fetch).mock.calls[0][0]).toBe('/api/group/bank?group_id=group-1&game_slug=aoc');
  await expect(result.current.adjustGold(1.5)).rejects.toThrow('Gold amount must be a non-zero safe integer');
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('reports API errors without retrying against another data client', async () => {
  const fetchMock = jest.fn()
    .mockResolvedValueOnce(response(readPayload))
    .mockResolvedValueOnce(response({ error: 'Forbidden' }, false, 403));
  global.fetch = fetchMock;
  const { result } = renderHook(() => useGuildBank('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  await expect(result.current.withdraw({ resource_id: 'resource-1', quantity: 1 })).rejects.toThrow('Forbidden');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
