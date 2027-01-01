/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { getPrisma } from '@/server/data/prisma';
import { createClient } from '@supabase/supabase-js';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, type GroupRole } from '@/lib/permissions';
import {
  permissionOverrideColumns,
  permissionOverrideSelect,
  supabasePermissionOverrideColumns,
  supabasePermissionOverrideSaveColumns,
} from '@/server/permissions/override-contract';
jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const id = '11111111-1111-1111-1111-111111111111';
const editorRolePermissions = () => Object.fromEntries(
  (['admin', 'officer', 'member', 'trial', 'pending'] as GroupRole[]).map(role => [
    role,
    Object.fromEntries(Object.keys(PERMISSIONS).map(permission => [
      permission,
      DEFAULT_ROLE_PERMISSIONS[role].has(permission),
    ])),
  ]),
);
const backend = process.env.APP_DATA_BACKEND;
const tx = { $queryRaw: jest.fn().mockResolvedValue([]), group_members: { findUnique: jest.fn() },
  group_permission_overrides: { findMany: jest.fn(), upsert: jest.fn() } };
const transaction = jest.fn(async (callback: (database: typeof tx) => Promise<unknown>) => callback(tx));
const request = (rolePermissions: unknown) => ({ url: `http://localhost/api/group/permissions?group_id=${id}`,
  nextUrl: new URL(`http://localhost/api/group/permissions?group_id=${id}`),
  json: async () => ({ groupId: id, rolePermissions }) }) as unknown as NextRequest;
beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id } });
  tx.group_members.findUnique.mockResolvedValue({ role: 'admin' });
  tx.group_permission_overrides.findMany.mockResolvedValue([]);
  const { getPrisma: mockGet } = jest.requireMock('@/server/data/prisma') as { getPrisma: jest.Mock };
  mockGet.mockReturnValue({ $transaction: transaction });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (backend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = backend;
  jest.restoreAllMocks();
});
it('persists dedicated permission booleans transactionally and supports standalone reads', async () => {
  const response = await POST(request({ member: { events_manage_rsvps: true }, officer: { events_manage_rsvps: false } }));
  expect(response.status).toBe(200);
  expect(tx.group_permission_overrides.upsert).toHaveBeenCalledTimes(2);
  expect(tx.group_permission_overrides.upsert.mock.calls[0][0]).toMatchObject({
    create: { group_id: id, role: 'member', events_manage_rsvps: true, events_read: true, events_rsvp: true, characters_create: true },
    update: { events_manage_rsvps: true },
  });
  expect((await GET(request({}))).status).toBe(200);
  expect(tx.group_permission_overrides.findMany).toHaveBeenCalledWith({
    where: { group_id: id }, orderBy: { role: 'asc' }, select: permissionOverrideSelect,
  });
  expect(getPrisma).toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});
it('uses a compatible permission projection for legacy Supabase reads', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';

  const membershipQuery: Record<string, jest.Mock> = {};
  membershipQuery.eq = jest.fn(() => membershipQuery as never);
  membershipQuery.maybeSingle = jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null });
  const overrideQuery: Record<string, jest.Mock> = {};
  overrideQuery.eq = jest.fn(() => overrideQuery as never);
  overrideQuery.order = jest.fn().mockResolvedValue({ data: [], error: null });
  const overrideSelect = jest.fn(() => overrideQuery);
  const client = {
    from: jest.fn((table: string) => {
      if (table === 'group_members') return { select: jest.fn(() => membershipQuery) };
      if (table === 'group_permission_overrides') return { select: overrideSelect };
      throw new Error(`Unexpected table in test mock: ${table}`);
    }),
  };
  jest.mocked(createClient).mockReturnValue(client as never);

  const response = await GET(request({}));

  expect(response.status).toBe(200);
  expect(overrideSelect).toHaveBeenCalledWith(supabasePermissionOverrideColumns);
  expect(supabasePermissionOverrideColumns).not.toContain('*');
  expect(supabasePermissionOverrideColumns).not.toContain('events_manage_rsvps');
  expect(supabasePermissionOverrideColumns).not.toContain('guild_bank_manage');
  expect(supabasePermissionOverrideColumns.split(', ').sort()).toEqual(
    Object.keys(permissionOverrideSelect).filter(column => column !== 'events_manage_rsvps' && column !== 'guild_bank_manage').sort(),
  );
  expect(permissionOverrideColumns.split(', ').sort()).toEqual(Object.keys(permissionOverrideSelect).sort());
});

it('saves the full legacy editor payload while excluding non-permission and unsupported columns', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  auth.mockResolvedValue({ user: { id } });

  const membershipQuery = {
    eq: jest.fn(),
    single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
  };
  membershipQuery.eq.mockReturnValue(membershipQuery);
  const upsert = jest.fn().mockResolvedValue({ error: null });
  const from = jest.fn((table: string) => table === 'group_members'
    ? { select: jest.fn(() => membershipQuery) }
    : { upsert });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const rolePermissions = editorRolePermissions();
  rolePermissions.member.events_read = false;
  const response = await POST(request(rolePermissions));

  expect(response.status).toBe(200);
  const [updates, options] = upsert.mock.calls[0];
  expect(options).toEqual({ onConflict: 'group_id,role' });
  expect(updates).toHaveLength(5);
  for (const update of updates) {
    expect(update.group_id).toBe(id);
    expect(update.role).toBeDefined();
    expect(update.updated_at).toBeDefined();
    expect(Object.keys(update).filter(key => key !== 'group_id' && key !== 'role' && key !== 'updated_at').sort())
      .toEqual(Array.from(supabasePermissionOverrideSaveColumns).sort());
    expect(Object.keys(update)).not.toContain('id');
    expect(Object.keys(update)).not.toContain('created_at');
    expect(Object.keys(update)).not.toContain('events_manage_rsvps');
    expect(Object.keys(update)).not.toContain('guild_bank_manage');
  }
  expect(updates.find((update: { role: string }) => update.role === 'member').events_read).toBe(false);
});

it('rejects unsupported permission changes without reporting success or writing rows', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  auth.mockResolvedValue({ user: { id } });

  const membershipQuery = {
    eq: jest.fn(),
    single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
  };
  membershipQuery.eq.mockReturnValue(membershipQuery);
  const upsert = jest.fn().mockResolvedValue({ error: null });
  const from = jest.fn((table: string) => table === 'group_members'
    ? { select: jest.fn(() => membershipQuery) }
    : { upsert });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const rolePermissions = editorRolePermissions();
  rolePermissions.member.events_manage_rsvps = true;
  rolePermissions.member.guild_bank_manage = true;
  const response = await POST(request(rolePermissions));

  expect(response.status).toBe(409);
  const { error } = await response.json();
  expect(error).toContain('events_manage_rsvps');
  expect(error).toContain('guild_bank_manage');
  expect(upsert).not.toHaveBeenCalled();
});

it('rejects metadata and identifier fields instead of allowing nested overrides', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  auth.mockResolvedValue({ user: { id } });

  const membershipQuery = {
    eq: jest.fn(),
    single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
  };
  membershipQuery.eq.mockReturnValue(membershipQuery);
  const upsert = jest.fn().mockResolvedValue({ error: null });
  const from = jest.fn((table: string) => table === 'group_members'
    ? { select: jest.fn(() => membershipQuery) }
    : { upsert });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await POST(request({
    member: { events_read: false, id: 'attacker-id', group_id: 'attacker-group', role: 'admin', updated_at: 'attacker-time' },
  }));

  expect(response.status).toBe(400);
  expect(upsert).not.toHaveBeenCalled();
});

it('denies pending legacy memberships and surfaces membership lookup errors', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  auth.mockResolvedValue({ user: { id } });

  const membershipQuery = {
    eq: jest.fn(),
    maybeSingle: jest.fn().mockResolvedValue({ data: { role: 'pending' }, error: null }),
  };
  membershipQuery.eq.mockReturnValue(membershipQuery);
  const from = jest.fn(() => ({ select: jest.fn(() => membershipQuery) }));
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const pendingResponse = await GET(request({}));
  expect(pendingResponse.status).toBe(403);
  expect(from).toHaveBeenCalledTimes(1);

  membershipQuery.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: 'database unavailable' } });
  const failedResponse = await GET(request({}));
  expect(failedResponse.status).toBe(500);
  expect(await failedResponse.json()).toMatchObject({ error: 'Failed to verify group membership' });
});
it('requires signed admin membership for writes, forbids immutable/unknown roles and malformed values', async () => {
  auth.mockResolvedValue(null);
  expect((await POST(request({ member: {} }))).status).toBe(401);
  auth.mockResolvedValue({ user: { id } });
  tx.group_members.findUnique.mockResolvedValue({ role: 'officer' });
  expect((await POST(request({ member: {} }))).status).toBe(403);
  tx.group_members.findUnique.mockResolvedValue({ role: 'admin' });
  for (const data of [{ bad: {} }, { member: { unknown: true } }, { trial: { events_manage_rsvps: 'yes' } },
    { pending: { events_manage_rsvps: true } }, { admin: { events_manage_rsvps: false } }]) {
    expect((await POST(request(data))).status).toBe(400);
  }
  expect(tx.group_permission_overrides.upsert).not.toHaveBeenCalled();
});
