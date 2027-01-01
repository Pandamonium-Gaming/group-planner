import { auth } from '@/auth';
import { createClient } from '@supabase/supabase-js';
import { getServerAuthStack } from '@/lib/authStack';
import { getRequestUser } from '../request-user';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/lib/authStack', () => ({ getServerAuthStack: jest.fn() }));

const mockAuth = jest.mocked(auth);
const mockCreateClient = jest.mocked(createClient);
const mockGetServerAuthStack = jest.mocked(getServerAuthStack);
const originalEnv = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
};
const request = (authorization?: string) => ({
  headers: { get: (name: string) => name.toLowerCase() === 'authorization' ? authorization ?? null : null },
}) as Request;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetServerAuthStack.mockReturnValue('v1');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
});

afterAll(() => {
  if (originalEnv.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalEnv.url;
  if (originalEnv.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalEnv.key;
});

it('resolves a v1 bearer token to its Supabase identity even when an Auth.js session exists', async () => {
  mockAuth.mockResolvedValue({ user: { id: 'authjs-user', name: 'Auth.js User' } } as never);
  const getUser = jest.fn().mockResolvedValue({
    data: { user: {
      id: 'supabase-user',
      user_metadata: { name: 'V1 User', provider_id: 'forged-discord-id' },
      identities: [{
        provider: 'discord',
        identity_data: { sub: '123456789012345678' },
      }],
    } },
    error: null,
  });
  mockCreateClient.mockReturnValue({ auth: { getUser } } as never);

  const user = await getRequestUser(request('Bearer v1-access-token'));

  expect(user).toMatchObject({
    id: 'supabase-user',
    displayName: 'V1 User',
    discordUsername: 'V1 User',
    discordId: '123456789012345678',
  });
  expect(getUser).toHaveBeenCalledWith('v1-access-token');
  expect(mockAuth).not.toHaveBeenCalled();
});

it('does not trust editable Discord identity metadata when no verified Discord identity exists', async () => {
  const getUser = jest.fn().mockResolvedValue({
    data: { user: {
      id: 'supabase-user',
      user_metadata: { provider_id: '123456789012345678' },
      identities: [{ provider: 'github', identity_data: { sub: '123456789012345678' } }],
    } },
    error: null,
  });
  mockCreateClient.mockReturnValue({ auth: { getUser } } as never);

  await expect(getRequestUser(request('Bearer v1-access-token'))).resolves.toMatchObject({
    id: 'supabase-user',
    discordId: null,
  });
});

it('resolves Auth.js identity in v2 when the request has no bearer token', async () => {
  mockGetServerAuthStack.mockReturnValue('v2');
  mockAuth.mockResolvedValue({
    user: { id: 'authjs-user', name: 'Auth.js User', discordId: 'discord-id' },
  } as never);

  await expect(getRequestUser(request())).resolves.toMatchObject({
    id: 'authjs-user',
    displayName: 'Auth.js User',
    discordId: 'discord-id',
  });
  expect(mockCreateClient).not.toHaveBeenCalled();
});

it('rejects invalid bearer tokens without falling back to an Auth.js session', async () => {
  mockGetServerAuthStack.mockReturnValue('v1');
  mockAuth.mockResolvedValue({ user: { id: 'authjs-user' } } as never);
  const getUser = jest.fn().mockResolvedValue({ data: { user: null }, error: new Error('Invalid token') });
  mockCreateClient.mockReturnValue({ auth: { getUser } } as never);

  await expect(getRequestUser(request('Bearer invalid-token'))).resolves.toBeNull();
  expect(mockAuth).not.toHaveBeenCalled();
});
