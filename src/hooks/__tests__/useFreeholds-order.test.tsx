import { renderHook, waitFor } from '@testing-library/react';
import { useFreeholds } from '../useFreeholds';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn(), auth: { getUser: jest.fn() } } }));

const mockSupabase = jest.mocked(supabase);

it('orders the legacy freehold list by name and then ID', async () => {
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    order: jest.fn(),
    then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
      resolve({ data: [], error: null }),
  };
  const orderCalls: Array<[string, { ascending?: boolean }]> = [];
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
    orderCalls.push([column, options]);
    return query;
  });
  mockSupabase.from.mockReturnValue(query as never);

  const { result } = renderHook(() => useFreeholds('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(orderCalls).toEqual([
    ['name', { ascending: true }],
    ['id', { ascending: true }],
  ]);
});
