import { renderHook, waitFor } from '@testing-library/react';
import { useCaravans } from '../useCaravans';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn(), auth: { getUser: jest.fn() } } }));

const mockSupabase = jest.mocked(supabase);

it('orders caravans and their waypoints deterministically', async () => {
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    order: jest.fn(),
    then: (resolve: (result: { data: unknown[]; error: null }) => unknown) => resolve({
      data: [{
        id: 'caravan-a',
        departure_at: '2026-11-05T18:00:00.000Z',
        caravan_escorts: [],
        caravan_waypoints: [
          { id: 'waypoint-b', order_index: 1 },
          { id: 'waypoint-a', order_index: 1 },
        ],
      }, {
        id: 'caravan-b',
        departure_at: '2026-11-05T18:00:00.000Z',
        caravan_escorts: [],
        caravan_waypoints: [],
      }],
      error: null,
    }),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.order.mockReturnValue(query);
  mockSupabase.from.mockReturnValue(query as never);

  const { result } = renderHook(() => useCaravans('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.caravans.map(caravan => caravan.id)).toEqual(['caravan-a', 'caravan-b']);
  expect(result.current.caravans[0].waypoints.map(waypoint => waypoint.id)).toEqual(['waypoint-a', 'waypoint-b']);
});
