/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '../route';

jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const mockRequestUser = jest.mocked(getRequestUser);
const mockBackend = jest.mocked(getDataBackend);
const mockCreateClient = jest.mocked(createClient);
const groupId = '11111111-1111-4111-8111-111111111111';
const characterId = '22222222-2222-4222-8222-222222222222';
const user = {
  id: 'authjs-user',
  discordId: 'discord-user',
  displayName: null,
  discordUsername: null,
  discordAvatar: null,
};

function request(url: string, body?: unknown) {
  return {
    nextUrl: new URL(url),
    headers: new Headers({ authorization: 'Bearer validated-by-request-user' }),
    json: async () => body,
  } as NextRequest;
}

function createSupabase(results: Record<string, unknown>) {
  const queries: Record<string, {
    select: jest.Mock; eq: jest.Mock; in: jest.Mock; order: jest.Mock;
    upsert: jest.Mock; delete: jest.Mock; single: jest.Mock; maybeSingle: jest.Mock;
    then: jest.Mock;
  }> = {};
  const client = {
    from: jest.fn((table: string) => {
      const query = queries[table] ??= {
        select: jest.fn(), eq: jest.fn(), in: jest.fn(), order: jest.fn(),
        upsert: jest.fn(), delete: jest.fn(), single: jest.fn(), maybeSingle: jest.fn(), then: jest.fn(),
      };
      for (const method of ['select', 'eq', 'in', 'order', 'upsert', 'delete'] as const) {
        query[method].mockReturnValue(query);
      }
      const result = results[table] ?? { data: [], error: null };
      query.then.mockImplementation((resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve));
      query.single.mockResolvedValue(result);
      query.maybeSingle.mockResolvedValue(result);
      return query;
    }),
  };
  return { client, queries };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockBackend.mockReturnValue('supabase');
  mockRequestUser.mockResolvedValue(user);
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('returns citizenships only after verifying membership and resolves linked identities', async () => {
  const row = { id: 'citizenship-one', character_id: characterId, node_name: 'Miraleth', is_mayor: true };
  const { client, queries } = createSupabase({
    users: { data: [{ id: 'legacy-user' }], error: null },
    group_members: { data: [{ user_id: 'legacy-user', role: 'member' }], error: null },
    node_citizenships: { data: [{ ...row, members: { clan_id: groupId } }], error: null },
  });
  mockCreateClient.mockReturnValue(client as never);

  const response = await GET(request(`http://localhost/api/group/citizenships?group_id=${groupId}`));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    citizenships: [{ ...row, is_council_member: false }],
  });
  expect(queries.users.eq).toHaveBeenCalledWith('discord_id', 'discord-user');
  expect(queries.group_members.in).toHaveBeenCalledWith('user_id', ['authjs-user', 'legacy-user']);
});

it('rejects unauthorized users and prevents non-owners from changing citizenships', async () => {
  mockRequestUser.mockResolvedValue(null);
  expect((await GET(request(`http://localhost/api/group/citizenships?group_id=${groupId}`))).status).toBe(401);

  mockRequestUser.mockResolvedValue(user);
  const { client } = createSupabase({
    users: { data: [{ id: 'legacy-user' }], error: null },
    group_members: { data: [{ user_id: 'legacy-user', role: 'member' }], error: null },
    members: { data: { id: characterId, user_id: 'someone-else' }, error: null },
  });
  mockCreateClient.mockReturnValue(client as never);

  const response = await POST(request('http://localhost/api/group/citizenships', {
    action: 'remove_citizenship', group_id: groupId, character_id: characterId,
  }));
  expect(response.status).toBe(403);
});

it('allows an owner to set a validated citizenship using the legacy backend', async () => {
  const { client, queries } = createSupabase({
    users: { data: [{ id: 'legacy-user' }], error: null },
    group_members: { data: [{ user_id: 'legacy-user', role: 'member' }], error: null },
    members: { data: { id: characterId, user_id: 'legacy-user' }, error: null },
    node_citizenships: { data: { id: 'citizenship-one' }, error: null },
  });
  mockCreateClient.mockReturnValue(client as never);

  const response = await POST(request('http://localhost/api/group/citizenships', {
    action: 'set_citizenship',
    group_id: groupId,
    character_id: characterId,
    citizenship: {
      node_name: ' Miraleth ',
      node_type: 'scientific',
      node_stage: 4,
      is_mayor: true,
    },
  }));

  expect(response.status).toBe(200);
  expect(queries.node_citizenships.upsert).toHaveBeenCalledWith(expect.objectContaining({
    character_id: characterId,
    node_name: 'Miraleth',
    node_type: 'scientific',
    node_stage: 4,
    is_mayor: true,
  }), { onConflict: 'character_id' });
});
