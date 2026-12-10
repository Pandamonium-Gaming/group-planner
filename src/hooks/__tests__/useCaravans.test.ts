import { act, renderHook, waitFor } from '@testing-library/react';
import { useCaravans } from '../useCaravans';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));

const groupId = '11111111-1111-4111-8111-111111111111';
const caravans = [
  {
    id: 'caravan-future',
    departure_at: '2099-06-15T18:00:00.000Z',
    status: 'recruiting',
    escorts: [{ id: 'escort-1', character: { name: 'Warrior One' } }],
    waypoints: [{ id: 'waypoint-1', order_index: 1, location_name: 'Rest stop' }],
  },
  { id: 'caravan-complete', departure_at: '2099-06-16T18:00:00.000Z', status: 'completed', escorts: [], waypoints: [] },
  { id: 'caravan-past', departure_at: '2000-06-16T18:00:00.000Z', status: 'failed', escorts: [], waypoints: [] },
];

it('loads API caravans with escort and waypoint details and filters upcoming events', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ caravans }),
  });
  const { result } = renderHook(() => useCaravans(groupId));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.caravans[0].escorts[0]?.character?.name).toBe('Warrior One');
  expect(result.current.caravans[0].waypoints[0]?.location_name).toBe('Rest stop');
  expect(result.current.upcomingCaravans.map(caravan => caravan.id)).toEqual(['caravan-future']);
});

it('reports API errors and invalid response shapes', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 500,
    json: async () => ({ error: 'Caravan request failed' }),
  });
  const { result } = renderHook(() => useCaravans(groupId));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBe('Caravan request failed');

  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ caravans: {} }),
  });
  await act(async () => result.current.refresh());
  expect(result.current.error).toBe('Invalid caravan response');
});
