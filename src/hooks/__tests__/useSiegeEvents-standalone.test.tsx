import { act, renderHook, waitFor } from '@testing-library/react';
import { useSiegeEvents } from '../useSiegeEvents';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({
  supabase: { from: jest.fn(), auth: { getUser: jest.fn() } },
}));

const groupId = '11111111-1111-4111-8111-111111111111';
const siegeId = '22222222-2222-4222-8222-222222222222';
const characterId = '33333333-3333-4333-8333-333333333333';
const rosterId = '44444444-4444-4444-8444-444444444444';
const siege = {
  id: siegeId, group_id: groupId, title: 'Castle siege', description: null, siege_type: 'castle_attack',
  target_name: 'Castle', starts_at: '2026-11-10T18:00:00.000Z', declaration_ends_at: null,
  max_participants: 250, frontline_needed: 80, ranged_needed: 60, healer_needed: 40,
  siege_operator_needed: 20, scout_needed: 10, reserve_needed: 40, is_cancelled: false, result: null,
  created_by: 'signed-user', created_at: '2026-11-03T00:00:00.000Z', updated_at: '2026-11-03T00:00:00.000Z',
  siege_roster: [{
    id: rosterId, siege_id: siegeId, character_id: characterId, user_id: 'signed-user',
    role: 'frontline', is_leader: false, priority: 0, status: 'signed_up',
    signed_up_at: '2026-11-03T00:00:00.000Z', confirmed_at: null, checked_in_at: null, note: null,
    members: { id: characterId, name: 'Tank', race: 'tulnar', primary_archetype: 'tank',
      secondary_archetype: 'fighter', level: 50, is_main: true },
  }],
};
const mockFetch = jest.fn();
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (_input: string, init?: RequestInit) => {
    if (!init?.method) return jsonResponse({ sieges: [siege] });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.action === 'create_siege') return jsonResponse(siege);
    return jsonResponse({ success: true });
  });
});

it('loads and mutates siege events and rosters through the signed API', async () => {
  const { result } = renderHook(() => useSiegeEvents(groupId));
  await waitFor(() => expect(result.current.sieges).toHaveLength(1));
  expect(result.current.sieges[0].group_id).toBe(groupId);
  expect(result.current.sieges[0].roster[0].character?.name).toBe('Tank');

  await act(async () => {
    await result.current.createSiege({
      title: 'New siege', siege_type: 'castle_attack', target_name: 'Keep',
      starts_at: '2026-11-10T18:00:00.000Z',
    });
    await result.current.updateSiege(siegeId, { title: 'Updated siege' });
    await result.current.cancelSiege(siegeId);
    await result.current.setSiegeResult(siegeId, 'victory');
    await result.current.signUp(siegeId, { character_id: characterId, role: 'frontline' });
    await result.current.withdraw(siegeId, characterId);
    await result.current.updateRosterStatus(rosterId, 'checked_in');
  });

  const actions = mockFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).action);
  expect(actions).toEqual([
    'create_siege', 'update_siege', 'cancel_siege', 'set_siege_result',
    'sign_up', 'withdraw', 'update_roster_status',
  ]);
  expect(supabase.from).not.toHaveBeenCalled();
  expect(supabase.auth.getUser).not.toHaveBeenCalled();
});
