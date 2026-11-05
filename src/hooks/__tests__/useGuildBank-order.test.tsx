import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useGuildBank } from '../useGuildBank';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({
  supabase: { from: jest.fn(), auth: { getUser: jest.fn() } },
}));

const mockSupabase = jest.mocked(supabase);

it('orders legacy guild-bank reads with stable ID tie-breakers', async () => {
  const bank = {
    id: 'bank-one',
    group_id: 'group-one',
    gold_balance: 0,
    created_at: '',
    updated_at: '',
  };
  const ordersByTable: Record<string, Array<[string, { ascending?: boolean }]>> = {};
  mockSupabase.from.mockImplementation((table: string) => {
    const query = {
      select: jest.fn(),
      eq: jest.fn(),
      gt: jest.fn(),
      in: jest.fn(),
      order: jest.fn(),
      limit: jest.fn(),
      maybeSingle: jest.fn().mockResolvedValue({ data: bank, error: null }),
      then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.gt.mockReturnValue(query);
    query.in.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
      (ordersByTable[table] ??= []).push([column, options]);
      return query;
    });
    return query as never;
  });

  const { result } = renderHook(() => useGuildBank('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(ordersByTable).toEqual({
    resource_catalog: [
      ['category', { ascending: true }],
      ['name', { ascending: true }],
      ['id', { ascending: true }],
    ],
    bank_inventory: [
      ['last_updated_at', { ascending: false }],
      ['id', { ascending: true }],
    ],
    bank_transactions: [
      ['created_at', { ascending: false }],
      ['id', { ascending: true }],
    ],
    resource_requests: [
      ['created_at', { ascending: false }],
      ['id', { ascending: true }],
    ],
  });
});
