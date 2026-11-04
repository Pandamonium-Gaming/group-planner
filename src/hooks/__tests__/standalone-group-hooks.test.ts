import { act, renderHook, waitFor } from '@testing-library/react';
import { useGroupData } from '../useGroupData';
import { useGroupMembership } from '../useGroupMembership';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('@/lib/auth', () => ({ applyToGroup: jest.fn(), getGroupMembership: jest.fn() }));
jest.mock('@/lib/discord', () => ({ sendDiscordWebhook: jest.fn() }));
jest.mock('@/lib/subscriberShips', () => ({ syncSubscriberShips: jest.fn(), updateSubscriberTier: jest.fn() }));
jest.mock('@/lib/character-permissions', () => ({
  canEditCharacter: () => false, canDeleteCharacter: () => false, canOfficerManageUser: () => false,
}));

const originalFetch = global.fetch;
const mockFetch = jest.fn();
const group = { id: 'group-1', slug: 'local-group', name: 'Local group' };
const character = { id: 'character-1', name: 'Local character', game_slug: 'aoc', user_id: 'user-1', member_professions: [] };
let mutationStatus: number;
let own: { role: string; is_creator: boolean; approved_at: string | null } | null;
let rosterStatus: number;
let subscriberSyncHandled: boolean;
let rosterGame: string;
const reply = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mutationStatus = 200;
  rosterStatus = 200;
  subscriberSyncHandled = false;
  rosterGame = 'aoc';
  own = { role: 'member', is_creator: false, approved_at: '2026-01-01' };
  mockFetch.mockImplementation(async (input: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return reply(mutationStatus === 200 ? { success: true, character, subscriberSyncHandled } : { error: 'Local API denied the operation' }, mutationStatus);
    }
    if (input.includes('by-slug')) return reply({ group });
    if (input.includes('auth/session')) return reply({ authenticated: true, user: { id: 'user-1' } });
    if (input.includes('view=self')) return reply({ membership: own });
    if (input.includes('view=memberships')) {
      return reply({ members: [{ id: 'membership-1', user_id: 'user-1', ...own, users: { display_name: 'Local user' } }] });
    }
    if (input.includes('/api/group/members?')) return reply({ members: [{ ...character, game_slug: rosterGame }] }, rosterStatus);
    throw new Error(`Unexpected API request: ${input}`);
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('v2 character operations never fall back to Supabase', () => {
  it('surfaces roster API failures rather than reading a remote database', async () => {
    rosterStatus = 500;
    const { result } = renderHook(() => useGroupData('local-group', 'aoc'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toContain('500');
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it.each([null, 'pending', 'member'] as const)('handles a denied roster for %s without masking approved-member errors', async role => {
    rosterStatus = 403;
    own = role ? { role, is_creator: false, approved_at: null } : null;
    const { result } = renderHook(() => useGroupData('local-group', 'aoc'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    if (role === 'member') expect(result.current.error).toContain('403');
    else expect(result.current.error).toBeNull();
    expect(result.current.characters).toEqual([]);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it.each(['create', 'update', 'delete', 'profession'] as const)('propagates %s denials without remote reads or writes', async action => {
    const { result } = renderHook(() => useGroupData('local-group', 'aoc'));
    await waitFor(() => expect(result.current.characters).toHaveLength(1));
    mutationStatus = 403;
    await act(async () => {
      const operation = action === 'create' ? result.current.addCharacter({ name: 'New character' })
        : action === 'update' ? result.current.updateCharacter(character.id, { name: 'Changed', rank: 'Veteran' })
          : action === 'delete' ? result.current.deleteCharacter(character.id)
            : result.current.setProfessionRank(character.id, 'mining', 2);
      await expect(operation).rejects.toThrow('Local API denied the operation');
    });
    expect(result.current.error).toBeNull();
    expect(supabase.from).not.toHaveBeenCalled();
    const posts = mockFetch.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    if (action === 'update') {
      expect(JSON.parse(posts[0][1].body)).toMatchObject({ action: 'update_character', changes: { name: 'Changed', rank: 'Veteran' } });
    }
  });

  it('leaves mutation authorization to the server so role overrides can grant access', async () => {
    const { result } = renderHook(() => useGroupData('local-group', 'aoc'));
    await waitFor(() => expect(result.current.characters).toHaveLength(1));
    await act(async () => { await result.current.updateCharacter(character.id, { name: 'Granted by override' }); });
    expect(mockFetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it.each(['create', 'update'] as const)('does not send a second ship mutation after atomic subscriber %s', async action => {
    subscriberSyncHandled = true;
    rosterGame = 'starcitizen';
    const { result } = renderHook(() => useGroupData('local-group', 'starcitizen'));
    await waitFor(() => expect(result.current.characters).toHaveLength(1));
    await act(async () => {
      if (action === 'create') await result.current.addCharacter({ name: 'Subscriber', subscriber_tier: 'imperator' });
      else await result.current.updateCharacter(character.id, { subscriber_tier: 'imperator' });
    });
    const posts = mockFetch.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0][1].body)[action === 'create' ? 'character' : 'changes']).toMatchObject({ subscriber_tier: 'imperator' });
    expect(supabase.from).not.toHaveBeenCalled();
  });
});

describe('v2 membership lookup and applications', () => {
  it.each([null, 'pending'] as const)('does not request private rosters for %s membership', async role => {
    own = role ? { role, is_creator: false, approved_at: null } : null;
    const { result } = renderHook(() => useGroupMembership(group.id, 'user-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.membership?.role ?? null).toBe(role);
    expect(result.current.error).toBeNull();
    expect(mockFetch.mock.calls.some(([input]) => input.includes('view=memberships'))).toBe(false);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it.each(['member', 'admin'] as const)('requests the appropriate roster for %s', async role => {
    own = { role, is_creator: role === 'admin', approved_at: '2026-01-01' };
    const { result } = renderHook(() => useGroupMembership(group.id, 'user-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.membership?.role).toBe(role);
    expect(mockFetch.mock.calls.some(([input]) => input.includes(`include_pending=${role === 'admin'}`))).toBe(true);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('applies using the signed-session API and displays the resulting pending membership', async () => {
    own = null;
    const { result } = renderHook(() => useGroupMembership(group.id, 'user-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    own = { role: 'pending', is_creator: false, approved_at: null };
    await act(async () => { await result.current.apply(); });
    expect(result.current.membership?.role).toBe('pending');
    const post = mockFetch.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(post?.[1].body)).toEqual({ action: 'apply', group_id: group.id });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('includes the active game when approving a member for the matching welcome notification', async () => {
    own = { role: 'admin', is_creator: true, approved_at: '2026-01-01' };
    const { result } = renderHook(() => useGroupMembership(group.id, 'user-1', 'wowforever'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.acceptMember('pending-membership'); });
    const post = mockFetch.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(post?.[1].body)).toEqual({
      action: 'accept_member',
      group_id: group.id,
      membership_id: 'pending-membership',
      game_slug: 'wowforever',
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
