import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useParties } from '../useParties';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);
const characters: never[] = [];

it('orders legacy parties by creation time and then ID', async () => {
  const orderCalls: Array<[string, { ascending?: boolean }]> = [];
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    order: jest.fn(),
    then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(resolve),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
    orderCalls.push([column, options]);
    return query;
  });
  mockSupabase.from.mockReturnValue(query as never);

  const { result } = renderHook(() => useParties('group-one', characters));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(orderCalls).toEqual([
    ['created_at', { ascending: false }],
    ['id', { ascending: true }],
  ]);
});
