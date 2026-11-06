import { renderHook, waitFor } from '@testing-library/react';
import { getSession } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { useBuilds } from '../useBuilds';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);
const mockGetSession = jest.mocked(getSession);

it('orders legacy builds and comments with stable ID tie-breakers', async () => {
  const ordersByTable: Record<string, Array<[string, { ascending?: boolean }]>> = {};
  mockGetSession.mockResolvedValue(null);
  mockSupabase.from.mockImplementation((table: string) => {
    const query = {
      select: jest.fn(),
      eq: jest.fn(),
      or: jest.fn(),
      order: jest.fn(),
      limit: jest.fn(),
      then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.or.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
      (ordersByTable[table] ??= []).push([column, options]);
      return query;
    });
    return query as never;
  });

  const { result } = renderHook(() => useBuilds(null));
  await waitFor(() => expect(result.current.loading).toBe(false));
  await result.current.getComments('build-one');

  expect(ordersByTable).toEqual({
    builds: [
      ['likes_count', { ascending: false }],
      ['id', { ascending: true }],
    ],
    build_comments: [
      ['created_at', { ascending: true }],
      ['id', { ascending: true }],
    ],
  });
});
