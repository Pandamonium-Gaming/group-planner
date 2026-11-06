import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useLootSystem } from '../useLootSystem';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn(), auth: { getUser: jest.fn() } } }));

const mockSupabase = jest.mocked(supabase);

it('orders the legacy loot leaderboard and history with stable tie-breakers', async () => {
  const ordersByTable: Record<string, Array<[string, { ascending?: boolean }]>> = {};
  mockSupabase.from.mockImplementation((table: string) => {
    const query = {
      select: jest.fn(),
      eq: jest.fn(),
      order: jest.fn(),
      limit: jest.fn(),
      maybeSingle: jest.fn().mockResolvedValue({
        data: { id: 'system-one', group_id: 'group-one', is_active: true },
        error: null,
      }),
      then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
      (ordersByTable[table] ??= []).push([column, options]);
      return query;
    });
    return query as never;
  });

  const { result } = renderHook(() => useLootSystem('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(ordersByTable).toEqual({
    dkp_points: [
      ['current_points', { ascending: false }],
      ['character_id', { ascending: true }],
    ],
    loot_history: [
      ['dropped_at', { ascending: false }],
      ['id', { ascending: true }],
    ],
  });
});
