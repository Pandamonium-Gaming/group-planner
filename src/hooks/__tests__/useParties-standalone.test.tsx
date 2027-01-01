import { act, renderHook, waitFor } from '@testing-library/react';
import { useParties } from '../useParties';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const groupId = '11111111-1111-4111-8111-111111111111';
const partyId = '22222222-2222-4222-8222-222222222222';
const characterId = '33333333-3333-4333-8333-333333333333';
const party = {
  id: partyId, group_id: groupId, name: 'Raid', description: null, created_by: 'signed-user',
  tanks_needed: 1, clerics_needed: 1, bards_needed: 1, ranged_dps_needed: 1, melee_dps_needed: 1,
  created_at: '2026-11-03T00:00:00.000Z', updated_at: '2026-11-03T00:00:00.000Z',
  party_roster: [{ id: 'roster-id', party_id: partyId, character_id: characterId, role: 'tank',
    is_confirmed: false, assigned_at: '2026-11-03T00:00:00.000Z' }],
};
const mockFetch = jest.fn();
const characters = [{ id: characterId, name: 'Tank' }] as never;
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (input: string, init?: RequestInit) => {
    if (!init?.method) return jsonResponse({ parties: [party] });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.action === 'create_party') return jsonResponse({ party: { ...party } });
    return jsonResponse({ success: true });
  });
});

it('loads and mutates parties through the signed API without querying Supabase', async () => {
  const { result } = renderHook(() => useParties(groupId, characters));
  await waitFor(() => expect(result.current.parties).toHaveLength(1));
  expect(result.current.parties[0].roster[0].character?.name).toBe('Tank');
  await act(async () => {
    await result.current.createParty({
      group_id: groupId, created_by: 'forged-user', name: 'New', tanks_needed: 1,
      clerics_needed: 1, bards_needed: 1, ranged_dps_needed: 1, melee_dps_needed: 1,
    });
    await result.current.updateParty(partyId, { name: 'Updated' });
    await result.current.assignCharacter(partyId, characterId, 'tank');
    await result.current.updateRosterRole(partyId, characterId, 'bard');
    await result.current.toggleConfirmed(partyId, characterId, true);
    await result.current.removeFromRoster(partyId, characterId);
    await result.current.deleteParty(partyId);
  });
  const actions = mockFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).action);
  expect(actions).toEqual([
    'create_party', 'update_party', 'assign_character', 'update_roster_role',
    'toggle_confirmed', 'remove_character', 'delete_party',
  ]);
  expect(JSON.stringify(mockFetch.mock.calls)).not.toContain('forged-user');
  expect(supabase.from).not.toHaveBeenCalled();
});
