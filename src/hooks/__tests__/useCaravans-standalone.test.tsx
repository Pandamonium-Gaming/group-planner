import { act, renderHook, waitFor } from '@testing-library/react';
import { useCaravans } from '../useCaravans';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({
  supabase: { from: jest.fn(), auth: { getUser: jest.fn() } },
}));

const groupId = '11111111-1111-4111-8111-111111111111';
const caravanId = '22222222-2222-4222-8222-222222222222';
const escortId = '33333333-3333-4333-8333-333333333333';
const waypointId = '44444444-4444-4444-8444-444444444444';
const caravan = {
  id: caravanId, group_id: groupId, title: 'Supply run', description: null, caravan_type: 'guild',
  origin_node: 'A', destination_node: 'B', departure_at: new Date(Date.now() + 86400000).toISOString(),
  estimated_arrival_at: null, cargo_description: null, cargo_value: 0, min_escorts: 2, max_escorts: 8,
  status: 'recruiting', escort_reward_gold: 0, escort_reward_dkp: 0,
  escorts: [{ id: escortId, caravan_id: caravanId, character_id: 'character-id', user_id: 'signed-user',
    role: 'escort', confirmed: false, checked_in: false, character: { name: 'Character One' } }],
  waypoints: [{ id: waypointId, caravan_id: caravanId, order_index: 1, location_name: 'Rest stop' }],
};
const mockFetch = jest.fn();
const jsonResponse = (body: unknown, ok = true) => ({ ok, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (_input: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return jsonResponse({ caravans: [caravan] });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.action === 'create_caravan') return jsonResponse({ id: caravanId });
    return jsonResponse({ success: true });
  });
});

it('loads and performs every caravan operation through the signed API', async () => {
  const { result } = renderHook(() => useCaravans(groupId));
  await waitFor(() => expect(result.current.caravans).toHaveLength(1));
  expect(result.current.caravans[0].escorts[0]?.character?.name).toBe('Character One');
  expect(result.current.caravans[0].waypoints[0]?.location_name).toBe('Rest stop');

  await act(async () => {
    await expect(result.current.createCaravan({
      title: 'New caravan', caravan_type: 'guild', origin_node: 'A', destination_node: 'B',
      departure_at: new Date().toISOString(),
    })).resolves.toBe(caravanId);
    await result.current.updateCaravan(caravanId, { title: 'Updated' });
    await result.current.updateStatus(caravanId, 'in_transit');
    await result.current.cancelCaravan(caravanId);
    await result.current.signUpAsEscort(caravanId, 'character-id', 'lead_escort');
    await result.current.withdrawEscort(caravanId, 'character-id');
    await result.current.confirmEscort(escortId);
    await result.current.addWaypoint(caravanId, { order_index: 2, location_name: 'Second stop' });
    await result.current.removeWaypoint(waypointId);
  });

  const actions = mockFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).action);
  expect(actions).toEqual([
    'create_caravan', 'update_caravan', 'update_status', 'update_status',
    'sign_up_as_escort', 'withdraw_escort', 'confirm_escort', 'add_waypoint', 'remove_waypoint',
  ]);
  expect(supabase.from).not.toHaveBeenCalled();
  expect(supabase.auth.getUser).not.toHaveBeenCalled();
});
