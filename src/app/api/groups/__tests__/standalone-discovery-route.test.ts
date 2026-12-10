/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET as getBySlug } from '../by-slug/route';
import { GET as getPublic } from '../public/route';
import { GET as getMine } from '../mine/route';
import { POST as postGroup } from '../route';
import { auth } from '@/auth';
import {
  findStandaloneGroupBySlug,
  listStandalonePublicGroups,
  listStandaloneUserGroups,
  searchStandalonePublicGroups,
  standaloneGroupLookupColumns,
} from '@/server/groups/group-repository';
import { createStandaloneGroup } from '@/server/groups/group-service';
import { createClient } from '@supabase/supabase-js';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/groups/group-service', () => ({ createStandaloneGroup: jest.fn() }));
jest.mock('@/server/groups/group-repository', () => ({
  ...jest.requireActual('@/server/groups/group-repository'),
  findStandaloneGroupBySlug: jest.fn(),
  listStandalonePublicGroups: jest.fn(),
  searchStandalonePublicGroups: jest.fn(),
  listStandaloneUserGroups: jest.fn(),
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const originalEnvironment = { ...process.env };
beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  process.env.AUTH_STACK = 'v2';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  jest.mocked(auth).mockResolvedValue(null);
});
afterEach(() => { process.env = { ...originalEnvironment }; });
const request = () => new NextRequest('http://localhost/api/groups/by-slug?slug=example');
const createRequest = (body: unknown) => new NextRequest('http://localhost/api/groups', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

it('denies group lookup without a signed session', async () => {
  expect((await getBySlug(request())).status).toBe(401);
  expect(findStandaloneGroupBySlug).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('looks up the requested group locally for a signed session', async () => {
  jest.mocked(auth).mockResolvedValue({ user: { id: 'local-user', discordId: null }, expires: '2099-01-01' });
  jest.mocked(findStandaloneGroupBySlug).mockResolvedValue(null);
  expect((await getBySlug(request())).status).toBe(404);
  expect(findStandaloneGroupBySlug).toHaveBeenCalledWith('example');
  expect(createClient).not.toHaveBeenCalled();
});

it('uses the same explicit safe group projection on the Supabase compatibility path', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  jest.mocked(auth).mockResolvedValue({ user: { id: 'local-user', discordId: null }, expires: '2099-01-01' });
  const maybeSingle = jest.fn().mockResolvedValue({ data: { id: 'group-1', slug: 'example' }, error: null });
  const eq = jest.fn().mockReturnValue({ maybeSingle });
  const select = jest.fn().mockReturnValue({ eq });
  const from = jest.fn().mockReturnValue({ select });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await getBySlug(request());

  expect(response.status).toBe(200);
  expect(select).toHaveBeenCalledWith(standaloneGroupLookupColumns);
  expect(standaloneGroupLookupColumns).not.toContain('*');
  expect(standaloneGroupLookupColumns).not.toMatch(/webhook_url|role_id/i);
});

it('lists public groups without requiring a session or remote credentials', async () => {
  jest.mocked(listStandalonePublicGroups).mockResolvedValue([{
    id: 'group-1', slug: 'example', name: 'Example', group_icon_url: null, public_description: null, recruitment_open: false,
  }]);
  const response = await getPublic(new NextRequest('http://localhost/api/groups/public'));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ groups: [{ slug: 'example' }] });
  expect(auth).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('searches public groups using the bounded PostgreSQL search path', async () => {
  jest.mocked(searchStandalonePublicGroups).mockResolvedValue([{ id: 'group-1', name: 'Example Guild', slug: 'example' }]);
  const response = await getPublic(new NextRequest('http://localhost/api/groups/public?q=%20example%20'));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ groups: [{ id: 'group-1', name: 'Example Guild', slug: 'example' }] });
  expect(searchStandalonePublicGroups).toHaveBeenCalledWith('example');
  expect(listStandalonePublicGroups).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('searches public groups on the Supabase path with the same projection and limit', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const query = {
    eq: jest.fn(),
    ilike: jest.fn(),
    order: jest.fn(),
    limit: jest.fn().mockResolvedValue({
      data: [{ id: 'group-1', name: 'Example Guild', slug: 'example' }],
      error: null,
    }),
  };
  query.eq.mockReturnValue(query);
  query.ilike.mockReturnValue(query);
  query.order.mockReturnValue(query);
  const select = jest.fn(() => query);
  const from = jest.fn(() => ({ select }));
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await getPublic(new NextRequest('http://localhost/api/groups/public?q=Example'));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    groups: [{ id: 'group-1', name: 'Example Guild', slug: 'example' }],
  });
  expect(select).toHaveBeenCalledWith('id, name, slug');
  expect(query.eq).toHaveBeenCalledWith('is_public', true);
  expect(query.ilike).toHaveBeenCalledWith('name', '%Example%');
  expect(query.order.mock.calls).toEqual([
    ['name', { ascending: true }],
    ['id', { ascending: true }],
  ]);
  expect(query.limit).toHaveBeenCalledWith(10);
});

it.each(['x', 'x'.repeat(81)])('rejects invalid public group search lengths', async query => {
  const response = await getPublic(new NextRequest(`http://localhost/api/groups/public?q=${encodeURIComponent(query)}`));
  expect(response.status).toBe(400);
  expect(searchStandalonePublicGroups).not.toHaveBeenCalled();
});

it('lists approved groups for the signed-in user from PostgreSQL only', async () => {
  jest.mocked(auth).mockResolvedValue({ user: { id: 'local-user', discordId: null }, expires: '2099-01-01' });
  jest.mocked(listStandaloneUserGroups).mockResolvedValue([{
    id: 'group-1', slug: 'example', name: 'Example', game: 'wowforever',
    role: 'member', isCreator: false, group_icon_url: null,
  }]);
  const response = await getMine(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ groups: [{ slug: 'example', role: 'member' }] });
  expect(listStandaloneUserGroups).toHaveBeenCalledWith('local-user');
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects anonymous user group listings and reports local lookup failures', async () => {
  expect((await getMine(request())).status).toBe(401);
  jest.mocked(auth).mockResolvedValue({ user: { id: 'local-user', discordId: null }, expires: '2099-01-01' });
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    jest.mocked(listStandaloneUserGroups).mockRejectedValueOnce(new Error('Local database unavailable'));
    expect((await getMine(request())).status).toBe(500);
    expect(log).toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  } finally { log.mockRestore(); }
});

it('returns an explicit failure instead of falling back to Supabase or an empty success', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    jest.mocked(listStandalonePublicGroups).mockRejectedValueOnce(new Error('Local database unavailable'));
    expect((await getPublic(new NextRequest('http://localhost/api/groups/public'))).status).toBe(500);
    expect(log).toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  } finally { log.mockRestore(); }
});

it('creates a group for the authenticated user without using Supabase', async () => {
  jest.mocked(auth).mockResolvedValue({ user: { id: 'local-user', discordId: null }, expires: '2099-01-01' });
  jest.mocked(createStandaloneGroup).mockResolvedValue({
    id: 'group-1', slug: 'example', name: 'Example', group_icon_url: null,
  });
  const response = await postGroup(createRequest({ slug: ' example ', name: ' Example ' }));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    group: { id: 'group-1', slug: 'example', name: 'Example', group_icon_url: null },
  });
  expect(createStandaloneGroup).toHaveBeenCalledWith('local-user', 'example', 'Example');
  expect(createClient).not.toHaveBeenCalled();
});

it('creates the group and creator membership atomically on the Supabase backend', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  jest.mocked(auth).mockResolvedValue({ user: { id: 'legacy-user', discordId: null }, expires: '2099-01-01' });

  const rpc = jest.fn().mockResolvedValue({
    data: { id: 'group-1', slug: 'example', name: 'Example', group_icon_url: null },
    error: null,
  });
  const client = {
    rpc,
  };
  jest.mocked(createClient).mockReturnValue(client as never);

  const response = await postGroup(createRequest({ slug: ' example ', name: ' Example ' }));

  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    group: { id: 'group-1', slug: 'example', name: 'Example', group_icon_url: null },
  });
  expect(createClient).toHaveBeenCalledWith('https://supabase.example', 'service-role', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  expect(rpc).toHaveBeenCalledWith('create_group_with_creator', {
    p_user_id: 'legacy-user',
    p_slug: 'example',
    p_name: 'Example',
  });
  expect(createStandaloneGroup).not.toHaveBeenCalled();
});

it('resolves Supabase-authenticated users from their bearer token', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.AUTH_STACK = 'v1';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';

  const userClient = { auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'legacy-user' } }, error: null }) } };
  const rpc = jest.fn().mockResolvedValue({
    data: { id: 'group-1', slug: 'example', name: 'Example', group_icon_url: null },
    error: null,
  });
  const adminClient = { rpc };
  jest.mocked(createClient)
    .mockReturnValueOnce(userClient as never)
    .mockReturnValueOnce(adminClient as never);

  const request = new NextRequest('http://localhost/api/groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access-token' },
    body: JSON.stringify({ slug: 'example', name: 'Example' }),
  });
  const response = await postGroup(request);

  expect(response.status).toBe(201);
  expect(userClient.auth.getUser).toHaveBeenCalledWith('access-token');
  expect(createClient).toHaveBeenNthCalledWith(1, 'https://supabase.example', 'anon-key', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  expect(createClient).toHaveBeenNthCalledWith(2, 'https://supabase.example', 'service-role', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

it('returns a conflict for a duplicate Supabase group slug', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  jest.mocked(auth).mockResolvedValue({ user: { id: 'legacy-user', discordId: null }, expires: '2099-01-01' });
  const rpc = jest.fn().mockResolvedValue({ data: null, error: { code: '23505', message: 'duplicate key' } });
  jest.mocked(createClient).mockReturnValue({ rpc } as never);

  const response = await postGroup(createRequest({ slug: 'example', name: 'Example' }));

  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: 'A group with this slug already exists' });
});

it('returns an error when the atomic Supabase group creation RPC fails', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  jest.mocked(auth).mockResolvedValue({ user: { id: 'legacy-user', discordId: null }, expires: '2099-01-01' });

  const rpc = jest.fn().mockResolvedValue({ data: null, error: { message: 'creator membership insert failed' } });
  jest.mocked(createClient).mockReturnValue({ rpc } as never);
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});

  try {
    const response = await postGroup(createRequest({ slug: 'example', name: 'Example' }));
    expect(response.status).toBe(500);
    expect(rpc).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
  }
});

it('requires a signed-in user and valid group fields before creating', async () => {
  expect((await postGroup(createRequest({ slug: 'example', name: 'Example' }))).status).toBe(401);
  jest.mocked(auth).mockResolvedValue({ user: { id: 'local-user', discordId: null }, expires: '2099-01-01' });
  expect((await postGroup(createRequest({ slug: 'x'.repeat(51), name: 'Example' }))).status).toBe(400);
  expect((await postGroup(createRequest({ slug: 'example', name: '' }))).status).toBe(400);
  expect(createStandaloneGroup).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('reports a duplicate slug as a conflict and logs unexpected database failures', async () => {
  jest.mocked(auth).mockResolvedValue({ user: { id: 'local-user', discordId: null }, expires: '2099-01-01' });
  jest.mocked(createStandaloneGroup).mockRejectedValueOnce({ code: 'P2002' });
  expect((await postGroup(createRequest({ slug: 'example', name: 'Example' }))).status).toBe(409);

  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    jest.mocked(createStandaloneGroup).mockRejectedValueOnce(new Error('Database unavailable'));
    expect((await postGroup(createRequest({ slug: 'example', name: 'Example' }))).status).toBe(500);
    expect(log).toHaveBeenCalled();
  } finally { log.mockRestore(); }
  expect(createClient).not.toHaveBeenCalled();
});
