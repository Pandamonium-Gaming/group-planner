import { act, renderHook, waitFor } from '@testing-library/react';
import { useNodeCitizenships } from '../useNodeCitizenships';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const groupId = '11111111-1111-4111-8111-111111111111';
const characterId = '22222222-2222-4222-8222-222222222222';
const citizenship = {
  id: '33333333-3333-4333-8333-333333333333',
  character_id: characterId,
  node_name: 'Miraleth',
  node_type: 'scientific',
  node_stage: 4,
  region: 'Riverlands',
  is_mayor: true,
  is_council_member: false,
  became_citizen_at: '2026-11-04T00:00:00.000Z',
  updated_at: '2026-11-04T00:00:00.000Z',
};
const mockFetch = jest.fn();
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (_input: string, init?: RequestInit) => {
    if (init?.method === 'GET') return jsonResponse({ citizenships: [citizenship] });
    return jsonResponse({ success: true });
  });
});

it('loads, groups and mutates citizenships through the signed API', async () => {
  const { result } = renderHook(() => useNodeCitizenships(groupId));
  await waitFor(() => expect(result.current.citizenships).toHaveLength(1));
  expect(result.current.distribution).toEqual([{
    group_id: groupId,
    node_name: 'Miraleth',
    node_type: 'scientific',
    node_stage: 4,
    citizen_count: 1,
    has_mayor: true,
    citizen_names: [],
  }]);

  await act(async () => {
    await result.current.setCitizenship(characterId, {
      node_name: 'Miraleth', node_type: 'scientific', node_stage: 4, is_mayor: true,
    });
    await result.current.removeCitizenship(characterId);
  });

  const actions = mockFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).action);
  expect(actions).toEqual(['set_citizenship', 'remove_citizenship']);
  expect(mockFetch).toHaveBeenCalledWith(
    `/api/group/citizenships?group_id=${groupId}`,
    expect.objectContaining({ method: 'GET', credentials: 'include', cache: 'no-store' })
  );
  expect(supabase.from).not.toHaveBeenCalled();
});
