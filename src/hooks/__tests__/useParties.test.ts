import { act, renderHook, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { PartyWithRoster } from '@/lib/types';
import { useParties } from '../useParties';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

const mockApiFetch = jest.mocked(apiFetch);
const groupId = '11111111-1111-4111-8111-111111111111';
const partyId = '22222222-2222-4222-8222-222222222222';
const characterId = '33333333-3333-4333-8333-333333333333';
const party: PartyWithRoster = {
  id: partyId,
  group_id: groupId,
  created_by: 'signed-user',
  name: 'Raid',
  description: undefined,
  tanks_needed: 1,
  clerics_needed: 1,
  bards_needed: 1,
  ranged_dps_needed: 1,
  melee_dps_needed: 1,
  created_at: '2026-11-03T00:00:00.000Z',
  updated_at: '2026-11-03T00:00:00.000Z',
  roster: [{
    id: 'roster-id',
    party_id: partyId,
    character_id: characterId,
    role: 'tank',
    is_confirmed: false,
    assigned_at: '2026-11-03T00:00:00.000Z',
  }],
};
const characters = [{ id: characterId, name: 'Tank' }] as never;
const response = (body: unknown, ok = true, status = 200) => ({
  ok, status, json: async () => body,
}) as Response;

beforeEach(() => {
  jest.clearAllMocks();
  mockApiFetch.mockImplementation(async (_input, init) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { action: string };
      return response(body.action === 'create_party' ? { party } : { success: true });
    }
    return response({ parties: [{ ...party, party_roster: party.roster }] });
  });
});

it('loads, enriches, and supports all party operations through the shared authenticated API', async () => {
  const { result } = renderHook(() => useParties(groupId, characters));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.parties[0].roster[0].character?.name).toBe('Tank');

  await act(async () => {
    await result.current.createParty({
      group_id: groupId,
      created_by: 'forged-user',
      name: 'New',
      tanks_needed: 1,
      clerics_needed: 1,
      bards_needed: 1,
      ranged_dps_needed: 1,
      melee_dps_needed: 1,
    });
    await result.current.updateParty(partyId, { name: 'Updated' });
    await result.current.assignCharacter(partyId, characterId, 'tank');
    await result.current.updateRosterRole(partyId, characterId, 'bard');
    await result.current.toggleConfirmed(partyId, characterId, true);
    await result.current.removeFromRoster(partyId, characterId);
    await result.current.deleteParty(partyId);
  });

  const actions = mockApiFetch.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)).action);
  expect(actions).toEqual([
    'create_party', 'update_party', 'assign_character', 'update_roster_role',
    'toggle_confirmed', 'remove_character', 'delete_party',
  ]);
  expect(JSON.stringify(mockApiFetch.mock.calls)).not.toContain('forged-user');
});

it('clears party state and exposes API read errors', async () => {
  mockApiFetch.mockResolvedValue(response({ error: 'Forbidden' }, false, 403));
  const { result } = renderHook(() => useParties(groupId, characters));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.parties).toEqual([]);
  expect(result.current.error).toBe('Forbidden');
});

it('surfaces mutation errors without retrying through another client', async () => {
  mockApiFetch
    .mockResolvedValueOnce(response({ parties: [{ ...party, party_roster: party.roster }] }))
    .mockResolvedValueOnce(response({ error: 'Forbidden' }, false, 403));
  const { result } = renderHook(() => useParties(groupId, characters));
  await waitFor(() => expect(result.current.loading).toBe(false));

  await expect(result.current.deleteParty(partyId)).rejects.toThrow('Forbidden');
  expect(mockApiFetch).toHaveBeenCalledTimes(2);
});
