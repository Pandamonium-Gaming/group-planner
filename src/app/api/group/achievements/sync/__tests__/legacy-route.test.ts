/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { getRequestUser } from '@/server/auth/request-user';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '../route';

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const mockBackend = jest.mocked(getDataBackend);
const mockRequestUser = jest.mocked(getRequestUser);
const mockCreateClient = jest.mocked(createClient);
const groupId = 'group-one';
const contextUser = {
  id: 'user-one',
  discordId: null,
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

function makeSupabaseClient(results: Record<string, unknown>) {
  const queries: Record<string, {
    select: jest.Mock;
    eq: jest.Mock;
    in: jest.Mock;
    order: jest.Mock;
    maybeSingle: jest.Mock;
    upsert: jest.Mock;
  }> = {};

  const client = {
    from: jest.fn((table: string) => {
      const query = queries[table] ??= {
        select: jest.fn(),
        eq: jest.fn(),
        in: jest.fn(),
        order: jest.fn(),
        maybeSingle: jest.fn(),
        upsert: jest.fn(),
      };
      for (const method of ['select', 'eq', 'in', 'maybeSingle'] as const) {
        query[method].mockReturnValue(query);
      }
      query.order.mockReturnValue(query);
      query.upsert.mockResolvedValue({ error: null });
      const result = results[table] ?? { data: [], error: null };
      query.in.mockResolvedValue(result);
      query.maybeSingle.mockResolvedValue(result);
      if (table !== 'group_members') {
        query.order.mockImplementationOnce(() => query).mockResolvedValue(result);
      }
      return query;
    }),
  };
  return { client, queries };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockBackend.mockReturnValue('supabase');
  mockRequestUser.mockResolvedValue(contextUser);
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
});

it('serves a merged snapshot for a verified member using the configured identity bridge', async () => {
  const definition = { id: 'achievement-one', name: 'First', requirement_value: 1 };
  const saved = { id: 'saved-one', group_id: groupId, achievement_id: definition.id, current_value: 1, is_unlocked: true };
  const { client, queries } = makeSupabaseClient({
    group_members: { data: [{ user_id: contextUser.id, role: 'member' }], error: null },
    achievement_definitions: { data: [definition], error: null },
    group_achievements: { data: [saved], error: null },
  });
  mockCreateClient.mockReturnValue(client as never);

  const result = await GET(request(`http://localhost/api/group/achievements/sync?group_id=${groupId}`));

  expect(result.status).toBe(200);
  expect((await result.json()).achievements).toEqual([{ ...saved, definition }]);
  expect(queries.group_members.in).toHaveBeenCalledWith('user_id', [contextUser.id]);
});

it('requires an authenticated member for reads and an officer or admin for writes', async () => {
  mockRequestUser.mockResolvedValue(null);
  expect((await GET(request(`http://localhost/api/group/achievements/sync?group_id=${groupId}`))).status).toBe(401);

  mockRequestUser.mockResolvedValue(contextUser);
  const { client } = makeSupabaseClient({
    group_members: { data: [{ user_id: contextUser.id, role: 'member' }], error: null },
  });
  mockCreateClient.mockReturnValue(client as never);
  const response = await POST(request('http://localhost/api/group/achievements/sync', {
    action: 'update_progress', group_id: groupId, achievement_id: 'achievement-one', value: 1,
  }));
  expect(response.status).toBe(403);
});

it('validates and saves manual progress through the authenticated route', async () => {
  const { client, queries } = makeSupabaseClient({
    group_members: { data: [{ user_id: contextUser.id, role: 'officer' }], error: null },
    achievement_definitions: { data: { requirement_value: 3 }, error: null },
  });
  mockCreateClient.mockReturnValue(client as never);

  const response = await POST(request('http://localhost/api/group/achievements/sync', {
    action: 'update_progress', group_id: groupId, achievement_id: 'achievement-one', value: 3,
  }));

  expect(response.status).toBe(200);
  expect(queries.group_achievements.upsert).toHaveBeenCalledWith(
    expect.objectContaining({ group_id: groupId, achievement_id: 'achievement-one', is_unlocked: true }),
    { onConflict: 'group_id,achievement_id' }
  );
});
