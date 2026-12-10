/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { getRequestUser } from '@/server/auth/request-user';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '../route';

jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const mockBackend = jest.mocked(getDataBackend);
const mockRequestUser = jest.mocked(getRequestUser);
const mockCreateClient = jest.mocked(createClient);
const groupId = 'group-one';
const user = {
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

function createSupabase(results: Record<string, unknown>) {
  const queries: Record<string, { select: jest.Mock; eq: jest.Mock; in: jest.Mock; order: jest.Mock;
    insert: jest.Mock; update: jest.Mock; single: jest.Mock; maybeSingle: jest.Mock; then: jest.Mock }> = {};
  const client = {
    from: jest.fn((table: string) => {
      const query = queries[table] ??= {
        select: jest.fn(),
        eq: jest.fn(),
        in: jest.fn(),
        order: jest.fn(),
        insert: jest.fn(),
        update: jest.fn(),
        single: jest.fn(),
        maybeSingle: jest.fn(),
        then: jest.fn(),
      };
      for (const method of ['select', 'eq', 'in', 'order', 'insert', 'update'] as const) {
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
});

it('restricts a regular member to their own summary and never loads officer alerts', async () => {
  const summaries = [
    { group_id: groupId, user_id: 'user-one', total_activities_30d: 4 },
    { group_id: groupId, user_id: 'other-user', total_activities_30d: 8 },
  ];
  const { client } = createSupabase({
    group_members: { data: [{ user_id: 'user-one', role: 'member' }], error: null },
    member_activity_summary: { data: summaries, error: null },
  });
  mockCreateClient.mockReturnValue(client as never);

  const response = await GET(request(`http://localhost/api/group/activity?group_id=${groupId}`));

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    summaries: [{ user_id: 'user-one' }],
    alerts: [],
  });
  expect(client.from).not.toHaveBeenCalledWith('inactivity_alerts');
});

it('uses the verified membership identity when logging and ignores a forged user ID', async () => {
  const { client, queries } = createSupabase({
    group_members: { data: [{ user_id: 'user-one', role: 'member' }], error: null },
    activity_log: { data: { id: 'activity-one' }, error: null },
  });
  mockCreateClient.mockReturnValue(client as never);

  const response = await POST(request('http://localhost/api/group/activity', {
    action: 'log_activity',
    group_id: groupId,
    user_id: 'forged-user',
    activity_type: 'login',
  }));

  expect(response.status).toBe(200);
  expect(queries.activity_log.insert).toHaveBeenCalledWith(expect.objectContaining({
    group_id: groupId,
    user_id: 'user-one',
    activity_type: 'login',
  }));
});

it('rejects anonymous calls and denies acknowledgements by non-leaders', async () => {
  mockRequestUser.mockResolvedValue(null);
  expect((await GET(request(`http://localhost/api/group/activity?group_id=${groupId}`))).status).toBe(401);

  mockRequestUser.mockResolvedValue(user);
  const { client } = createSupabase({
    group_members: { data: [{ user_id: 'user-one', role: 'member' }], error: null },
  });
  mockCreateClient.mockReturnValue(client as never);
  const response = await POST(request('http://localhost/api/group/activity', {
    action: 'acknowledge_alert', group_id: groupId, alert_id: 'alert-one',
  }));
  expect(response.status).toBe(403);
});
