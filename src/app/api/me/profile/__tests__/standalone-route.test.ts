/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, PATCH } from '../route';
import { auth } from '@/auth';
import { getServerAuthStack } from '@/lib/authStack';
import { findOrCreateUserProfileById, updateUserProfileById } from '@/server/users/user-profile-repository';
import { createClient } from '@supabase/supabase-js';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/authStack', () => ({ getServerAuthStack: jest.fn() }));
jest.mock('@/server/users/user-profile-repository', () => ({
  findOrCreateUserProfileById: jest.fn(),
  updateUserProfileById: jest.fn(),
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const originalEnvironment = { ...process.env };
const profile = {
  id: 'application-user', discord_id: '123456789012345678',
  discord_username: 'Discord name', discord_avatar: null, display_name: 'Custom name', timezone: 'UTC',
};

function request(body?: unknown, bearerToken?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  return new NextRequest('http://localhost/api/me/profile', body === undefined
    ? { headers }
    : { method: 'PATCH', headers, body: JSON.stringify(body) });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  jest.mocked(getServerAuthStack).mockReturnValue('v2');
  jest.mocked(auth).mockResolvedValue({ user: { id: profile.id, discordId: profile.discord_id }, expires: '2099-01-01' });
  jest.mocked(findOrCreateUserProfileById).mockResolvedValue(profile);
  jest.mocked(updateUserProfileById).mockResolvedValue(profile);
});

afterEach(() => { process.env = { ...originalEnvironment }; });

it('reads the session application profile without any Supabase client', async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ profile });
  expect(findOrCreateUserProfileById).toHaveBeenCalledWith(profile.id, expect.any(Object));
  expect(createClient).not.toHaveBeenCalled();
});

it('updates only allowed fields on the session account, ignoring client-supplied identity', async () => {
  const response = await PATCH(request({
    id: 'another-user', discord_id: 'attacker-input', display_name: '  My name  ', timezone: 'Europe/London',
  }));
  expect(response.status).toBe(200);
  expect(updateUserProfileById).toHaveBeenCalledWith(profile.id, { display_name: 'My name', timezone: 'Europe/London' });
  expect(createClient).not.toHaveBeenCalled();
});

it('allows clearing a custom display name without modifying Discord identity', async () => {
  const response = await PATCH(request({ display_name: null }));
  expect(response.status).toBe(200);
  expect(updateUserProfileById).toHaveBeenCalledWith(profile.id, { display_name: null });
});

it('denies both reads and writes without a signed application session', async () => {
  jest.mocked(auth).mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await PATCH(request({ display_name: 'Name' }))).status).toBe(401);
  expect(findOrCreateUserProfileById).not.toHaveBeenCalled();
  expect(updateUserProfileById).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it.each([{ display_name: 'x'.repeat(101) }, { display_name: 'bad\nname' }, { display_name: 42 }, {}])(
  'rejects invalid or empty profile updates before any write: %j', async body => {
    expect((await PATCH(request(body))).status).toBe(400);
    expect(updateUserProfileById).not.toHaveBeenCalled();
  },
);

it('surfaces local database failure without remote fallback or success response', async () => {
  jest.mocked(updateUserProfileById).mockRejectedValueOnce(new Error('Local database unavailable'));
  const response = await PATCH(request({ display_name: 'Name' }));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: 'Local database unavailable' });
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects v1 requests without a bearer token in standalone mode', async () => {
  jest.mocked(getServerAuthStack).mockReturnValue('v1');
  expect((await GET(request())).status).toBe(401);
  expect(createClient).not.toHaveBeenCalled();
});

it('resolves a v1 bearer token and reads the local profile', async () => {
  jest.mocked(getServerAuthStack).mockReturnValue('v1');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  const getUser = jest.fn().mockResolvedValue({
    data: { user: { id: profile.id, user_metadata: { name: 'Discord name' } } },
    error: null,
  });
  jest.mocked(createClient).mockReturnValue({ auth: { getUser } } as never);

  const response = await GET(request(undefined, 'v1-access-token'));

  expect(response.status).toBe(200);
  expect(getUser).toHaveBeenCalledWith('v1-access-token');
  expect(findOrCreateUserProfileById).toHaveBeenCalledWith(profile.id, expect.any(Object));
});
