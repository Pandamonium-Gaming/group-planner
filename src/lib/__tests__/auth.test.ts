import {
  signInWithDiscord, signOut, getSession, onAuthStateChange,
  createGroup, getGroupBySlug, syncDiscordIdToMembers,
} from '../auth';

const mockLoadSupabase = jest.fn();
const mockSignIn = jest.fn();
const mockSignOut = jest.fn();
const mockSession = jest.fn();
const mockSubscribe = jest.fn();
const mockUser = jest.fn();
const mockFrom = jest.fn();
const mockFetch = jest.fn();

jest.mock('../supabase', () => {
  mockLoadSupabase();
  return {
    supabase: {
      auth: {
        signInWithOAuth: mockSignIn, signOut: mockSignOut,
        getSession: mockSession, onAuthStateChange: mockSubscribe, getUser: mockUser,
      },
      from: mockFrom,
    },
  };
});
jest.mock('../url', () => ({ getURL: () => 'http://localhost:3000/' }));
jest.mock('../apiFetch', () => ({
  apiFetch: (...args: unknown[]) => mockFetch(...args),
}));

const group = { id: 'group-id', slug: 'test-group', name: 'Test Group', group_icon_url: null };

beforeEach(() => jest.clearAllMocks());

it('does not load Supabase when importing the auth module or using group APIs', async () => {
  expect(mockLoadSupabase).not.toHaveBeenCalled();
  mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ group }) });
  await expect(createGroup(group.slug, group.name)).resolves.toEqual(group);
  await expect(getGroupBySlug(group.slug)).resolves.toEqual(group);
  expect(mockLoadSupabase).not.toHaveBeenCalled();
  expect(mockFrom).not.toHaveBeenCalled();
});

it('preserves legacy Discord sign-in and reports OAuth errors', async () => {
  const data = { url: 'https://discord.com/oauth/authorize' };
  mockSignIn.mockResolvedValueOnce({ data, error: null });
  await expect(signInWithDiscord('/dashboard')).resolves.toEqual(data);
  expect(mockSignIn).toHaveBeenCalledWith({
    provider: 'discord',
    options: { redirectTo: 'http://localhost:3000/auth/callback', scopes: 'identify' },
  });
  mockSignIn.mockResolvedValueOnce({ error: new Error('OAuth failed') });
  await expect(signInWithDiscord()).rejects.toThrow('OAuth failed');
});

it('preserves legacy sign-out and reports failures', async () => {
  mockSignOut.mockResolvedValueOnce({ error: null });
  await signOut();
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  mockSignOut.mockResolvedValueOnce({ error: new Error('Sign out failed') });
  await expect(signOut()).rejects.toThrow('Sign out failed');
});

it('returns legacy sessions, including null, and reports failures', async () => {
  const session = { user: { id: 'user-id' }, access_token: 'test-token' };
  mockSession.mockResolvedValueOnce({ data: { session }, error: null });
  await expect(getSession()).resolves.toEqual(session);
  mockSession.mockResolvedValueOnce({ data: { session: null }, error: null });
  await expect(getSession()).resolves.toBeNull();
  mockSession.mockResolvedValueOnce({ data: { session: null }, error: new Error('Session failed') });
  await expect(getSession()).rejects.toThrow('Session failed');
});

it('returns the legacy subscription after loading the client', async () => {
  const subscription = { unsubscribe: jest.fn() };
  const callback = jest.fn();
  mockSubscribe.mockReturnValue({ data: { subscription } });
  await expect(onAuthStateChange(callback)).resolves.toEqual({ subscription });
  expect(mockSubscribe).toHaveBeenCalledWith(callback);
});

it('creates groups without accepting a client-supplied identity', async () => {
  mockFetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ group }) });
  await expect(createGroup(group.slug, group.name)).resolves.toEqual(group);
  expect(mockFetch).toHaveBeenCalledWith('/api/groups', {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: group.slug, name: group.name }),
  });
});

it('rejects failed and incomplete group creation responses', async () => {
  mockFetch.mockResolvedValueOnce({
    ok: false, status: 409, json: async () => ({ error: 'Group name is already taken' }),
  });
  await expect(createGroup('test', 'Test')).rejects.toThrow('Group name is already taken');
  mockFetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({}) });
  await expect(createGroup('test', 'Test')).rejects.toThrow('Group creation returned no group');
});

it('encodes group slugs and preserves the missing-group response', async () => {
  mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ group }) });
  await expect(getGroupBySlug('test group')).resolves.toEqual(group);
  expect(mockFetch).toHaveBeenCalledWith('/api/groups/by-slug?slug=test%20group', {
    credentials: 'include', cache: 'no-store',
  });
  mockFetch.mockResolvedValueOnce({ ok: false, status: 404 });
  await expect(getGroupBySlug('missing')).resolves.toBeNull();
});

it('reports lookup failures and malformed API responses instead of hiding them', async () => {
  mockFetch.mockResolvedValueOnce({
    ok: false, status: 500, json: async () => ({ error: 'Lookup failed' }),
  });
  await expect(getGroupBySlug('test')).rejects.toThrow('Lookup failed');
  mockFetch.mockResolvedValueOnce({
    ok: true, status: 200, json: async () => { throw new SyntaxError('Invalid JSON'); },
  });
  await expect(getGroupBySlug('test')).rejects.toThrow('Invalid JSON');
});

it('syncs only missing Discord IDs for the authenticated legacy account', async () => {
  mockUser.mockResolvedValue({
    data: { user: { id: 'user-id', user_metadata: { provider_id: 'discord-id' } } }, error: null,
  });
  const query = {
    update: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
    is: jest.fn().mockReturnThis(), select: jest.fn().mockResolvedValue({ data: [{ id: 'member-id' }], error: null }),
  };
  mockFrom.mockReturnValue(query);
  await expect(syncDiscordIdToMembers('user-id')).resolves.toBe(1);
  expect(mockFrom).toHaveBeenCalledWith('members');
  expect(query.update).toHaveBeenCalledWith({ discord_id: 'discord-id' });
  expect(query.eq).toHaveBeenCalledWith('user_id', 'user-id');
  expect(query.is).toHaveBeenCalledWith('discord_id', null);
});

it.each([null, { id: 'different-user', user_metadata: { provider_id: 'discord-id' } }])(
  'does not sync another account or an unauthenticated account (%j)', async user => {
    mockUser.mockResolvedValue({ data: { user }, error: null });
    await expect(syncDiscordIdToMembers('user-id')).resolves.toBe(0);
    expect(mockFrom).not.toHaveBeenCalled();
  }
);

it('logs missing legacy Discord metadata and does not write', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation();
  try {
    mockUser.mockResolvedValue({ data: { user: { id: 'user-id', user_metadata: {} } }, error: null });
    await expect(syncDiscordIdToMembers('user-id')).resolves.toBe(0);
    expect(warn).toHaveBeenCalledWith('No Discord ID found in auth metadata for user user-id');
    expect(mockFrom).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

it('logs legacy sync failures without blocking the OAuth callback', async () => {
  const error = new Error('Auth service down');
  const log = jest.spyOn(console, 'error').mockImplementation();
  try {
    mockUser.mockRejectedValueOnce(error);
    await expect(syncDiscordIdToMembers('user-id')).resolves.toBe(0);
    expect(log).toHaveBeenCalledWith('Error syncing Discord ID to members:', error);
  } finally { log.mockRestore(); }
});
