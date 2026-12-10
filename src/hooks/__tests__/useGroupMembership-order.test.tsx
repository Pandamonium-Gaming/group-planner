import { renderHook, waitFor } from '@testing-library/react';
import { useGroupMembership } from '../useGroupMembership';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: (...args: Parameters<typeof fetch>) => global.fetch(...args) }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);

it('loads the signed-in membership and roster through the API', async () => {
  const fetchMock = jest.fn()
    .mockResolvedValueOnce({
      ok: true, json: async () => ({ membership: { role: 'admin', is_creator: true, approved_at: null } }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        members: [{
          id: 'membership-one', user_id: 'user-one', role: 'admin', is_creator: true,
          users: { display_name: 'Admin', discord_username: 'admin', discord_avatar: null },
        }],
      }),
    });
  global.fetch = fetchMock;

  const { result } = renderHook(() => useGroupMembership('group-one', 'user-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.membership).toMatchObject({ role: 'admin', isCreator: true, isApproved: true });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    '/api/group/members?group_id=group-one&view=self',
    '/api/group/members?group_id=group-one&game_slug=aoc&view=memberships&include_pending=true',
  ]);
  expect(mockSupabase.from).not.toHaveBeenCalled();
});
