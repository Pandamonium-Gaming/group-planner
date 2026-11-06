import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useAlliances } from '../useAlliances';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);

it('orders legacy alliance memberships and preserves their order in the alliance list', async () => {
  const membershipOrders: Array<[string, { ascending?: boolean }]> = [];
  const membershipsQuery = {
    select: jest.fn(),
    eq: jest.fn(),
    in: jest.fn(),
    order: jest.fn(),
    then: (resolve: (result: { data: Array<{ alliance_id: string }>; error: null }) => unknown) =>
      Promise.resolve({
        data: [
          { alliance_id: 'alliance-first' },
          { alliance_id: 'alliance-second' },
        ],
        error: null,
      }).then(resolve),
  };
  membershipsQuery.select.mockReturnValue(membershipsQuery);
  membershipsQuery.eq.mockReturnValue(membershipsQuery);
  membershipsQuery.in.mockReturnValue(membershipsQuery);
  membershipsQuery.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
    membershipOrders.push([column, options]);
    return membershipsQuery;
  });
  const firstAlliance = { id: 'alliance-first', alliance_members: [] };
  const secondAlliance = { id: 'alliance-second', alliance_members: [] };
  const alliancesQuery = {
    select: jest.fn(),
    in: jest.fn(),
  };
  alliancesQuery.select.mockReturnValue(alliancesQuery);
  alliancesQuery.in.mockResolvedValue({
    data: [secondAlliance, firstAlliance],
    error: null,
  });
  mockSupabase.from
    .mockReturnValueOnce(membershipsQuery as never)
    .mockReturnValueOnce(alliancesQuery as never);

  const { result } = renderHook(() => useAlliances('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(mockSupabase.from).toHaveBeenCalledWith('alliance_members');
  expect(membershipOrders).toEqual([
    ['created_at', { ascending: true }],
    ['id', { ascending: true }],
  ]);
  expect(result.current.alliances.map((alliance) => alliance.id)).toEqual([
    firstAlliance.id,
    secondAlliance.id,
  ]);
});
