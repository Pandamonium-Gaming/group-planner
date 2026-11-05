import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useAchievements } from '../useAchievements';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);

it('orders legacy achievement definitions and progress with ID tie-breakers', async () => {
  const ordersByTable: Record<string, Array<[string, { ascending?: boolean }]>> = {};
  const createQuery = (table: string) => {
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
      (ordersByTable[table] ??= []).push([column, options]);
      return query;
    });
    return query;
  };
  mockSupabase.from
    .mockReturnValueOnce(createQuery('achievement_definitions') as never)
    .mockReturnValueOnce(createQuery('group_achievements') as never);

  const { result } = renderHook(() => useAchievements('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(ordersByTable).toEqual({
    achievement_definitions: [
      ['sort_order', { ascending: true }],
      ['id', { ascending: true }],
    ],
    group_achievements: [
      ['created_at', { ascending: true }],
      ['id', { ascending: true }],
    ],
  });
});
