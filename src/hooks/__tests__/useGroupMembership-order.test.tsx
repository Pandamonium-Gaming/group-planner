import { renderHook, waitFor } from '@testing-library/react';
import { useGroupMembership } from '../useGroupMembership';
import { getGroupMembership } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/auth', () => ({
  applyToGroup: jest.fn(),
  getGroupMembership: jest.fn(),
}));
jest.mock('@/lib/discord', () => ({ sendDiscordWebhook: jest.fn() }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockGetGroupMembership = jest.mocked(getGroupMembership);
const mockSupabase = jest.mocked(supabase);

it('orders the legacy membership roster by role and then ID', async () => {
  const orderCalls: string[] = [];
  type Query = {
    eq: jest.Mock;
    order: jest.Mock;
    then: (resolve: (result: { data: unknown[]; error: null }) => unknown) => unknown;
  };
  let query: Query;
  query = {
    eq: jest.fn((): Query => query),
    order: jest.fn((column: string): Query => {
      orderCalls.push(column);
      return query;
    }),
    then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
      resolve({ data: [], error: null }),
  };
  mockGetGroupMembership.mockResolvedValue({
    group_id: 'group-one',
    role: 'admin',
    is_creator: true,
    approved_at: null,
  });
  mockSupabase.from.mockReturnValue({
    select: jest.fn(() => query),
  } as never);

  const { result } = renderHook(() => useGroupMembership('group-one', 'user-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(orderCalls).toEqual(['role', 'id']);
});
