import { act, renderHook, waitFor } from '@testing-library/react';
import { useAlliances } from '../useAlliances';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const groupId = '11111111-1111-4111-8111-111111111111';
const allianceId = '22222222-2222-4222-8222-222222222222';
const membershipId = '33333333-3333-4333-8333-333333333333';
const alliance = {
  id: allianceId, name: 'The Coalition', description: null, leader_group_id: groupId,
  is_public: true, max_guilds: 10, formed_at: '2026-11-04T00:00:00.000Z',
  updated_at: '2026-11-04T00:00:00.000Z',
  members: [{
    id: membershipId, alliance_id: allianceId, group_id: groupId, status: 'active',
    is_founder: true, can_invite: true, can_create_events: true,
    clan: { name: 'Founders', slug: 'founders' },
  }],
};
const mockFetch = jest.fn();
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (_input: string, init?: RequestInit) => {
    if (!init?.method) return jsonResponse({ alliances: [alliance] });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.action === 'create_alliance') return jsonResponse({ id: allianceId });
    return jsonResponse({ success: true });
  });
});

it('loads alliances and performs every alliance operation through the signed API', async () => {
  const { result } = renderHook(() => useAlliances(groupId));
  await waitFor(() => expect(result.current.alliances).toHaveLength(1));
  expect(result.current.myAlliance?.id).toBe(allianceId);
  expect(result.current.myAlliance?.members[0]?.clan?.name).toBe('Founders');

  await act(async () => {
    await expect(result.current.createAlliance({
      name: 'New coalition', description: 'Shared goals', is_public: true, max_guilds: 5,
    })).resolves.toBe(allianceId);
    await result.current.updateAlliance(allianceId, { name: 'Renamed' });
    await result.current.dissolveAlliance(allianceId);
    await result.current.inviteGuild(allianceId, 'target-group');
    await result.current.respondToInvite(membershipId, true);
    await result.current.leaveAlliance(allianceId);
    await result.current.updateMemberPermissions(membershipId, false, true);
  });

  const actions = mockFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).action);
  expect(actions).toEqual([
    'create_alliance', 'update_alliance', 'dissolve_alliance', 'invite_group',
    'respond_to_invite', 'leave_alliance', 'update_member_permissions',
  ]);
  expect(supabase.from).not.toHaveBeenCalled();
});
