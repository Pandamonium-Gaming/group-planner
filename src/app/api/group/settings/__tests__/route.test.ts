import { GET, POST } from '../route';
import { recruitmentApplicationColumns, recruitmentApplicationSelect } from '@/server/groups/settings-contract';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';

jest.mock('@/server/groups/settings-route', () => ({ standaloneSettingsRequest: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

jest.mock('@/auth', () => ({
  auth: jest.fn(),
}));

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(),
}));

const { auth } = jest.requireMock('@/auth') as {
  auth: jest.Mock;
};

const { createClient } = jest.requireMock('@supabase/supabase-js') as {
  createClient: jest.Mock;
};
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);

type MockState = {
  membershipRole: 'admin' | 'officer' | 'member' | 'trial' | 'pending';
  groupUpdateError: { message: string } | null;
  updatedGroupsPayload: Record<string, unknown> | null;
};

const mockState: MockState = {
  membershipRole: 'admin',
  groupUpdateError: null,
  updatedGroupsPayload: null,
};

function createMockAdminClient() {
  const groupMembersSelect = jest.fn(() => {
    const query: any = {};
    query.eq = jest.fn(() => query);
    query.in = jest.fn(() => query);
    query.neq = jest.fn(() => query);
    query.limit = jest.fn(() => query);
    query.maybeSingle = jest.fn().mockResolvedValue({
      data: { role: mockState.membershipRole },
      error: null,
    });
    return query;
  });

  const groupsUpdate = jest.fn((payload: Record<string, unknown>) => {
    mockState.updatedGroupsPayload = payload;
    return {
      eq: jest.fn().mockResolvedValue({ error: mockState.groupUpdateError }),
    };
  });

  return {
    from: jest.fn((table: string) => {
      if (table === 'group_members') {
        return {
          select: groupMembersSelect,
        };
      }

      if (table === 'groups') {
        return {
          update: groupsUpdate,
        };
      }

      if (table === 'users') {
        return {
          select: jest.fn(() => ({
            eq: jest.fn().mockResolvedValue({ data: [], error: null }),
          })),
        };
      }

      throw new Error(`Unexpected table in test mock: ${table}`);
    }),
  };
}

function makeRequest(payload: unknown) {
  return {
    headers: {
      get: (_name: string) => null,
    },
    json: async () => payload,
  };
}

describe('POST /api/group/settings', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';

    mockState.membershipRole = 'admin';
    mockState.groupUpdateError = null;
    mockState.updatedGroupsPayload = null;
    mockPermissions.mockResolvedValue({
      groupId: 'group-1',
      userId: 'actor-user-id',
      role: 'admin',
      permissions: ['recruitment_manage', 'settings_edit', 'settings_edit_roles'],
    });

    auth.mockResolvedValue({
      user: {
        id: 'actor-user-id',
        discordId: 'discord-123',
      },
    });

    createClient.mockImplementation(() => createMockAdminClient());
  });

  it('loads only the recruitment application fields shared with the standalone contract', async () => {
    const membershipQuery: Record<string, jest.Mock> = {};
    for (const method of ['eq', 'in', 'neq', 'limit']) {
      membershipQuery[method] = jest.fn(() => membershipQuery as never);
    }
    membershipQuery.maybeSingle = jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null });

    const applicationQuery: Record<string, jest.Mock> = {};
    applicationQuery.eq = jest.fn(() => applicationQuery as never);
    applicationQuery.order = jest.fn(() => applicationQuery as never);
    applicationQuery.order.mockReturnValueOnce(applicationQuery as never).mockResolvedValueOnce({
      data: [{ id: 'application-1', group_id: 'group-1', discord_username: 'player', status: 'pending' }],
      error: null,
    });
    const applicationSelect = jest.fn(() => applicationQuery);

    const from = jest.fn((table: string) => {
      if (table === 'users') {
        return { select: jest.fn(() => ({ eq: jest.fn().mockResolvedValue({ data: [], error: null }) })) };
      }
      if (table === 'group_members') {
        return { select: jest.fn(() => membershipQuery) };
      }
      if (table === 'groups') {
        return { select: jest.fn(() => ({ eq: jest.fn(() => ({
          maybeSingle: jest.fn().mockResolvedValue({ data: { is_public: true }, error: null }),
        })) })) };
      }
      if (table === 'recruitment_applications') {
        return { select: applicationSelect };
      }
      throw new Error(`Unexpected table in test mock: ${table}`);
    });
    createClient.mockReturnValue({ from } as never);

    const response = await GET({
      url: 'http://localhost/api/group/settings?group_id=group-1&view=recruitment_overview',
      headers: { get: () => null },
    } as never);

    expect(response.status).toBe(200);
    expect(from.mock.calls.map(([table]) => table)).toContain('recruitment_applications');
    expect(applicationSelect).toHaveBeenCalledWith(recruitmentApplicationColumns);
    expect(recruitmentApplicationColumns).not.toContain('*');
    expect(recruitmentApplicationColumns.split(', ').sort()).toEqual(Object.keys(recruitmentApplicationSelect).sort());
    expect(applicationQuery.order.mock.calls).toEqual([
      ['created_at', { ascending: false }],
      ['id', { ascending: true }],
    ]);
  });

  it('rejects unknown fields instead of returning a partial settings projection', async () => {
    const groupsSelect = jest.fn();
    const from = jest.fn((table: string) => {
      if (table === 'users') return { select: jest.fn(() => ({ eq: jest.fn().mockResolvedValue({ data: [], error: null }) })) };
      if (table === 'group_members') return { select: jest.fn(() => {
        const query = { eq: jest.fn(), in: jest.fn(), neq: jest.fn(), limit: jest.fn(), maybeSingle: jest.fn() };
        query.eq.mockReturnValue(query as never);
        query.in.mockReturnValue(query as never);
        query.neq.mockReturnValue(query as never);
        query.limit.mockReturnValue(query as never);
        query.maybeSingle.mockResolvedValue({ data: { role: 'admin' }, error: null });
        return query;
      }) };
      if (table === 'groups') return { select: groupsSelect };
      throw new Error(`Unexpected table: ${table}`);
    });
    createClient.mockReturnValue({ from } as never);

    const response = await GET({
      url: 'http://localhost/api/group/settings?group_id=group-1&view=group_fields&fields=notify_on_events,secret_field',
      headers: { get: () => null },
    } as never);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Unsupported settings fields' });
    expect(groupsSelect).not.toHaveBeenCalled();
  });

  it('enforces effective per-field permissions for settings reads', async () => {
    mockPermissions.mockResolvedValue({
      groupId: 'group-1',
      userId: 'actor-user-id',
      role: 'member',
      permissions: ['settings_edit_roles'],
    });
    const groupsSelect = jest.fn((fields: string) => ({
      eq: jest.fn(() => ({
        maybeSingle: jest.fn().mockResolvedValue({ data: { [fields]: true }, error: null }),
      })),
    }));
    const from = jest.fn((table: string) => {
      if (table === 'users') return { select: jest.fn(() => ({ eq: jest.fn().mockResolvedValue({ data: [], error: null }) })) };
      if (table === 'group_members') return { select: jest.fn(() => {
        const query = { eq: jest.fn(), in: jest.fn(), neq: jest.fn(), limit: jest.fn(), maybeSingle: jest.fn() };
        query.eq.mockReturnValue(query as never);
        query.in.mockReturnValue(query as never);
        query.neq.mockReturnValue(query as never);
        query.limit.mockReturnValue(query as never);
        query.maybeSingle.mockResolvedValue({ data: { role: 'member' }, error: null });
        return query;
      }) };
      if (table === 'groups') return { select: groupsSelect };
      throw new Error(`Unexpected table: ${table}`);
    });
    createClient.mockReturnValue({ from } as never);

    const rankSettings = await GET({
      url: 'http://localhost/api/group/settings?group_id=group-1&view=group_fields&fields=sc_ranks_enabled',
      headers: { get: () => null },
    } as never);
    expect(rankSettings.status).toBe(200);
    expect(groupsSelect).toHaveBeenCalledWith('sc_ranks_enabled');

    const webhookSettings = await GET({
      url: 'http://localhost/api/group/settings?group_id=group-1&view=group_fields&fields=group_webhook_url',
      headers: { get: () => null },
    } as never);
    expect(webhookSettings.status).toBe(403);
    expect(groupsSelect).toHaveBeenCalledTimes(1);
  });

  it('accepts rank settings fields and filters out unknown fields', async () => {
    const request = makeRequest({
      action: 'update_group_fields',
      group_id: 'group-1',
      changes: {
        sc_ranks_enabled: true,
        sc_custom_ranks: [{ id: 'lead', name: 'Lead', hierarchy: 1 }],
        ignored_field: 'should-not-be-updated',
      },
    });

    const response = await POST(request as any);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true });
    expect(mockState.updatedGroupsPayload).toEqual({
      sc_ranks_enabled: true,
      sc_custom_ranks: [{ id: 'lead', name: 'Lead', hierarchy: 1 }],
    });
  });

  it('returns 400 when no allowed fields are provided', async () => {
    const request = makeRequest({
      action: 'update_group_fields',
      group_id: 'group-1',
      changes: {
        completely_invalid: true,
      },
    });

    const response = await POST(request as any);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({ error: 'No allowed fields to update' });
  });

  it('returns 403 when role lacks permission to update settings fields', async () => {
    mockState.membershipRole = 'member';

    const request = makeRequest({
      action: 'update_group_fields',
      group_id: 'group-1',
      changes: {
        sc_ranks_enabled: true,
      },
    });

    const response = await POST(request as any);
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body).toEqual({ error: 'Forbidden' });
  });
});
