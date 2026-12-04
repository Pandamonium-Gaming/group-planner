import { act, renderHook, waitFor } from '@testing-library/react';
import { useGuildBank } from '../useGuildBank';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/supabase', () => ({
  supabase: { from: jest.fn(), auth: { getUser: jest.fn() } },
}));

const mockSupabase = jest.mocked(supabase);
const originalStack = process.env.NEXT_PUBLIC_AUTH_STACK;
const originalFetch = global.fetch;
const bank = {
  id: 'bank-1', group_id: 'group-1', name: 'Treasury', gold_balance: 0,
  deposit_min_role: 'member', withdraw_min_role: 'officer',
};
const bankReadResponse = {
  bank, inventory: [], transactions: [], requests: [], resourceCatalog: [],
};
const response = (payload: unknown, ok = true, status = 200) => ({
  ok, status, json: async () => payload,
}) as Response;

beforeEach(() => {
  process.env.NEXT_PUBLIC_AUTH_STACK = 'v2';
  global.fetch = jest.fn().mockResolvedValue(response(bankReadResponse));
  jest.clearAllMocks();
});
afterEach(() => {
  if (originalStack === undefined) delete process.env.NEXT_PUBLIC_AUTH_STACK;
  else process.env.NEXT_PUBLIC_AUTH_STACK = originalStack;
  global.fetch = originalFetch;
});

it('loads and mutates guild bank data through the signed API without using Supabase', async () => {
  const { result } = renderHook(() => useGuildBank('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.bank).toEqual(bank);

  await act(async () => {
    await result.current.deposit({ resource_id: 'resource-1', quantity: 3, notes: 'Contribution' });
  });

  expect(global.fetch).toHaveBeenCalledWith('/api/group/bank?group_id=group-1&game_slug=aoc', expect.objectContaining({
    credentials: 'include', cache: 'no-store',
  }));
  expect(global.fetch).toHaveBeenCalledWith('/api/group/bank', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({
      action: 'deposit', group_id: 'group-1', resource_id: 'resource-1', quantity: 3, notes: 'Contribution',
      game_slug: 'aoc',
    }),
  }));
  expect(mockSupabase.from).not.toHaveBeenCalled();
});

it('surfaces failed v2 mutations without retrying through Supabase', async () => {
  const fetchMock = jest.fn()
    .mockResolvedValueOnce(response(bankReadResponse))
    .mockResolvedValueOnce(response({ error: 'Forbidden' }, false, 403));
  global.fetch = fetchMock;
  const { result } = renderHook(() => useGuildBank('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  await act(async () => {
    await expect(result.current.withdraw({ resource_id: 'resource-1', quantity: 1 }))
      .rejects.toThrow('Forbidden');
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(mockSupabase.from).not.toHaveBeenCalled();
});
