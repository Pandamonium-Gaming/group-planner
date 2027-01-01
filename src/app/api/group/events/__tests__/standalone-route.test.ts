/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { GET as publicGet } from '@/app/api/events/public/route';
import { mutateStandaloneEvent, readStandaloneEvents, readStandalonePublicEvents } from '@/server/groups/event-service';
import { MemberRequestError } from '@/server/groups/member-request';
import { createClient } from '@supabase/supabase-js';
import { EVENT_GUEST_RSVP_SELECT } from '@/lib/events';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/event-service', () => ({
  mutateStandaloneEvent: jest.fn(),
  readStandaloneEvents: jest.fn(),
  readStandalonePublicEvents: jest.fn(),
}));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
jest.mock('@/lib/authStack', () => ({ getServerAuthStack: () => 'v2' }));
const backend = process.env.APP_DATA_BACKEND;
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const body = { action: 'set_rsvp', group_id: 'group-one', event_id: 'event-one', user_id: 'forged' };
const request = { url: 'http://localhost/api/group/events?group_id=group-one&game_slug=wowforever',
  nextUrl: new URL('http://localhost/api/group/events?group_id=group-one&game_slug=wowforever'),
  headers: { get: () => null }, json: async () => body } as unknown as NextRequest;
beforeEach(() => {
  jest.resetAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.mocked(getGroupPermissionsSnapshot).mockResolvedValue({
    groupId: 'group-one', userId: 'signed-user', role: 'member', permissions: ['events_read'],
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (backend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = backend;
  if (supabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = supabaseUrl;
  if (supabaseServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = supabaseServiceRoleKey;
  jest.restoreAllMocks();
});
it('uses signed identity and group/game scope for reads and mutations, never remote clients', async () => {
  jest.mocked(readStandaloneEvents).mockResolvedValue({ events: [], announcements: [], current_user_id: 'signed-user' });
  jest.mocked(mutateStandaloneEvent).mockResolvedValue({ success: true, status: 'waitlisted' });
  expect((await GET(request)).status).toBe(200);
  expect(readStandaloneEvents).toHaveBeenCalledWith('signed-user', 'group-one', 'wowforever');
  const saved = await POST(request);
  expect(await saved.json()).toMatchObject({ status: 'waitlisted' });
  expect(mutateStandaloneEvent).toHaveBeenCalledWith('signed-user', body);
  expect(createClient).not.toHaveBeenCalled();
});
it('allows anonymous public reads without invoking authentication or Supabase', async () => {
  auth.mockResolvedValue(null);
  jest.mocked(readStandalonePublicEvents).mockResolvedValue({ events: [] });
  expect((await publicGet(request)).status).toBe(200);
  expect(readStandalonePublicEvents).toHaveBeenCalledWith('group-one');
  expect(auth).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});
it('omits guest email from legacy member event rosters', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const membershipQuery: Record<string, jest.Mock> = {};
  for (const method of ['eq', 'neq']) membershipQuery[method] = jest.fn(() => membershipQuery as never);
  membershipQuery.maybeSingle = jest.fn().mockResolvedValue({ data: { role: 'member' }, error: null });
  const eventQuery: Record<string, jest.Mock> = {};
  for (const method of ['eq', 'gte', 'in']) eventQuery[method] = jest.fn(() => eventQuery as never);
  eventQuery.order = jest.fn(() => eventQuery as never);
  eventQuery.order.mockReturnValueOnce(eventQuery as never).mockResolvedValueOnce({ data: [], error: null });
  const announcementsQuery: Record<string, jest.Mock> = {};
  for (const method of ['eq', 'order']) announcementsQuery[method] = jest.fn(() => announcementsQuery as never);
  announcementsQuery.order.mockReturnValue(announcementsQuery as never);
  announcementsQuery.limit = jest.fn().mockResolvedValue({ data: [], error: null });
  const eventSelect = jest.fn((_selection: string) => eventQuery);
  const from = jest.fn((table: string) => {
    if (table === 'group_members') return { select: jest.fn(() => membershipQuery) };
    if (table === 'events') return { select: eventSelect };
    if (table === 'announcements') return { select: jest.fn(() => announcementsQuery) };
    throw new Error(`Unexpected table in test mock: ${table}`);
  });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const aliasRequest = {
    ...request,
    url: 'http://localhost/api/group/events?group_id=group-one&game_slug=star-citizen',
    nextUrl: new URL('http://localhost/api/group/events?group_id=group-one&game_slug=star-citizen'),
  } as NextRequest;
  const response = await GET(aliasRequest);

  expect(response.status).toBe(200);
  expect(eventQuery.in).toHaveBeenCalledWith('game_slug', ['starcitizen', 'star-citizen', 'sc']);
  expect(await response.json()).toMatchObject({ current_user_id: 'signed-user' });
  const selection = eventSelect.mock.calls[0][0] as string;
  expect(selection).toContain(`guest_event_rsvps (${EVENT_GUEST_RSVP_SELECT})`);
  expect(selection).not.toMatch(/\bguest_email\b/);
  expect(selection).not.toMatch(/\bwaitlisted_at\b/);
  expect(eventQuery.order.mock.calls).toEqual([
    ['starts_at', { ascending: true }],
    ['id', { ascending: true }],
  ]);
  expect(announcementsQuery.order.mock.calls).toEqual([
    ['is_pinned', { ascending: false }],
    ['created_at', { ascending: false }],
    ['id', { ascending: true }],
  ]);
});
it('omits unchanged RSVP details on legacy upsert but forwards explicit clears', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const membershipQuery: Record<string, jest.Mock> = {};
  for (const method of ['eq', 'neq']) membershipQuery[method] = jest.fn(() => membershipQuery as never);
  membershipQuery.maybeSingle = jest.fn().mockResolvedValue({ data: { id: 'membership', role: 'member' }, error: null });
  const eventQuery: Record<string, jest.Mock> = {};
  eventQuery.eq = jest.fn(() => eventQuery as never);
  eventQuery.maybeSingle = jest.fn().mockResolvedValue({ data: { id: 'event-one', game_slug: 'aoc' }, error: null });
  const upsert = jest.fn().mockResolvedValue({ error: null });
  const from = jest.fn((table: string) => {
    if (table === 'group_members') return { select: jest.fn(() => membershipQuery) };
    if (table === 'events') return { select: jest.fn(() => eventQuery) };
    if (table === 'event_rsvps') return { upsert };
    throw new Error(`Unexpected table in test mock: ${table}`);
  });
  jest.mocked(createClient).mockReturnValue({ from } as never);
  const payload = { action: 'set_rsvp', group_id: 'group-one', event_id: 'event-one', status: 'maybe' };
  const legacyRequest = { ...request, json: async () => payload } as NextRequest;
  expect((await POST(legacyRequest)).status).toBe(200);
  const omitted = upsert.mock.calls[0][0];
  expect(omitted).not.toHaveProperty('character_id');
  expect(omitted).not.toHaveProperty('note');

  const clearRequest = { ...request, json: async () => ({ ...payload, character_id: null, note: null }) } as NextRequest;
  expect((await POST(clearRequest)).status).toBe(200);
  expect(upsert.mock.calls[1][0]).toMatchObject({ character_id: null, note: null });
});
it('rejects unsupported legacy event game filters', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const from = jest.fn();
  jest.mocked(createClient).mockReturnValue({ from } as never);
  const invalidRequest = {
    ...request,
    url: 'http://localhost/api/group/events?group_id=group-one&game_slug=unknown',
    nextUrl: new URL('http://localhost/api/group/events?group_id=group-one&game_slug=unknown'),
  } as NextRequest;

  const response = await GET(invalidRequest);

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Invalid game' });
  expect(from).not.toHaveBeenCalled();
});
it('requires effective event-read permission and surfaces permission lookup failures', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  jest.mocked(createClient).mockReturnValue({ from: jest.fn() } as never);
  jest.mocked(getGroupPermissionsSnapshot).mockResolvedValue({
    groupId: 'group-one', userId: 'signed-user', role: 'member', permissions: [],
  });

  expect((await GET(request)).status).toBe(403);

  jest.mocked(getGroupPermissionsSnapshot).mockRejectedValueOnce(new Error('permission database unavailable'));
  const failed = await GET(request);
  expect(failed.status).toBe(500);
  expect(await failed.json()).toMatchObject({ error: 'Failed to verify membership' });
});
it('reports missing authentication, malformed bodies, domain errors and internal failures explicitly', async () => {
  auth.mockResolvedValue(null);
  expect((await GET(request)).status).toBe(401);
  expect((await POST(request)).status).toBe(401);
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(request, 'json').mockRejectedValueOnce(new SyntaxError());
  expect((await POST(request)).status).toBe(400);
  jest.mocked(mutateStandaloneEvent).mockRejectedValue(new MemberRequestError(409, 'Game removed', 'game_not_enabled'));
  expect(await (await POST(request)).json()).toMatchObject({ code: 'game_not_enabled' });
  jest.mocked(mutateStandaloneEvent).mockRejectedValue(new Error('private database details'));
  const failed = await POST(request);
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({ error: 'Event request failed' });
  expect(createClient).not.toHaveBeenCalled();
});
