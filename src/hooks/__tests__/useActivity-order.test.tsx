import { renderHook, waitFor } from '@testing-library/react';
import { useActivity } from '../useActivity';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);

it('orders activity summaries and inactivity alerts with stable tie-breakers', async () => {
  const orderCalls = new Map<string, Array<[string, { ascending?: boolean }]>>();
  const queries = new Map<string, { select: jest.Mock }>();

  for (const table of ['member_activity_summary', 'inactivity_alerts']) {
    const calls: Array<[string, { ascending?: boolean }]> = [];
    orderCalls.set(table, calls);
    type Query = {
      eq: jest.Mock;
      order: jest.Mock;
      then: (resolve: (result: { data: unknown[]; error: null }) => unknown) => unknown;
    };
    const query: Query = {
      eq: jest.fn(),
      order: jest.fn(),
      then: (resolve) => resolve({ data: [], error: null }),
    };
    query.eq.mockReturnValue(query);
    query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
      calls.push([column, options]);
      return query;
    });
    queries.set(table, { select: jest.fn(() => query) });
  }
  mockSupabase.from.mockImplementation((table: string) => queries.get(table) as never);

  const { result } = renderHook(() => useActivity('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(orderCalls.get('member_activity_summary')).toEqual([
    ['total_activities_30d', { ascending: false }],
    ['user_id', { ascending: true }],
  ]);
  expect(orderCalls.get('inactivity_alerts')).toEqual([
    ['days_inactive', { ascending: false }],
    ['id', { ascending: true }],
  ]);
});
