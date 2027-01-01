import { act, renderHook, waitFor } from '@testing-library/react';
import { useFreeholds } from '../useFreeholds';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn(), auth: { getUser: jest.fn() } } }));

const groupId = '11111111-1111-4111-8111-111111111111';
const freeholdId = '22222222-2222-4222-8222-222222222222';
const buildingId = '33333333-3333-4333-8333-333333333333';
const freehold = {
  id: freeholdId, group_id: groupId, owner_id: 'signed-user', owner_character_id: null,
  name: 'Green Acres', node_name: 'Winstead', region: 'Riverlands', coordinates: null,
  size: 'medium', is_public: true, description: null, established_at: '2026-11-03T00:00:00.000Z',
  updated_at: '2026-11-03T00:00:00.000Z', owner: { display_name: 'Member One' },
  owner_character: null, buildings: [{
    id: buildingId, freehold_id: freeholdId, building_type: 'smelter', building_name: null,
    tier: 1, profession_id: null, is_guild_accessible: false, usage_fee: 0,
    built_at: '2026-11-03T00:00:00.000Z', upgraded_at: null,
  }],
};
const mockFetch = jest.fn();
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (_input: string, init?: RequestInit) => {
    if (!init?.method) return jsonResponse({ freeholds: [freehold], myFreeholdId: freeholdId });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.action === 'create_freehold') return jsonResponse(freehold);
    return jsonResponse({ success: true });
  });
});

it('loads and mutates freeholds and buildings through the signed API', async () => {
  const { result } = renderHook(() => useFreeholds(groupId));
  await waitFor(() => expect(result.current.freeholds).toHaveLength(1));
  expect(result.current.myFreehold?.id).toBe(freeholdId);
  expect(result.current.freeholds[0].owner?.display_name).toBe('Member One');

  await act(async () => {
    await result.current.createFreehold({ name: 'New freehold', size: 'small', is_public: false });
    await result.current.updateFreehold(freeholdId, { name: 'Updated' });
    await result.current.deleteFreehold(freeholdId);
    await result.current.addBuilding(freeholdId, { building_type: 'forge', tier: 2 });
    await result.current.updateBuilding(buildingId, { tier: 3 });
    await result.current.removeBuilding(buildingId);
  });
  const actions = mockFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).action);
  expect(actions).toEqual([
    'create_freehold', 'update_freehold', 'delete_freehold',
    'add_building', 'update_building', 'remove_building',
  ]);
  expect(supabase.from).not.toHaveBeenCalled();
  expect(supabase.auth.getUser).not.toHaveBeenCalled();
});
