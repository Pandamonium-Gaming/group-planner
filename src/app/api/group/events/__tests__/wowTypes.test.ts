/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';

jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), NextResponse: {
  json: (body: unknown, init?: { status?: number }) => ({ status: init?.status || 200, json: async () => body }),
} }));
jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue({ user: { id: 'admin' } }) }));
jest.mock('@/lib/authStack', () => ({ getServerAuthStack: () => 'v2' }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/event-route', () => ({ standaloneEventRequest: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({
  getGroupPermissionsSnapshot: jest.fn().mockResolvedValue({
    groupId: 'group', userId: 'admin', role: 'admin', permissions: ['events_read'],
  }),
}));

const { createClient } = jest.requireMock('@supabase/supabase-js') as { createClient: jest.Mock };
const insert = jest.fn();
const update = jest.fn();
const select = jest.fn();
const previous = { id: 'event', group_id: 'group', created_by: 'admin', game_slug: 'wowforever', event_type: 'farming_gear' };
let singleError: { message: string } | null = null;

function request(payload: unknown) {
  return new NextRequest('https://planner.test/api/group/events', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  singleError = null;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  createClient.mockReturnValue({
    from: (table: string) => {
      const query = {
        select: (columns: string) => { select(table, columns); return query; }, eq: () => query, neq: () => query,
        gte: () => query, in: () => query, order: () => query, limit: () => query,
        maybeSingle: async () => ({ data: table === 'group_members' ? { role: 'admin' } : previous, error: null }),
        single: async () => (singleError ? { data: null, error: singleError } : { data: previous, error: null }),
        insert: (data: unknown) => { insert(data); return query; },
        update: (data: unknown) => { update(data); return query; },
        then: (resolve: (value: { error: null }) => unknown) => resolve({ error: null }),
      };
      return query;
    },
  });
});

it('loads selected character class/spec fields on the authenticated event screen', async () => {
  const request = new NextRequest('https://planner.test/api/group/events?group_id=group&game_slug=wowforever');
  expect((await GET(request)).status).toBe(200);
  expect(select).toHaveBeenCalledWith('events', expect.stringContaining(
    'character:members(id, name, primary_archetype, secondary_archetype, ror_class, wow_class, wow_main_spec)'
  ));
});
it.each(['dungeon', 'leveling', 'world_pvp', 'battleground_pvp', 'arena_pvp'])('accepts new WoW %s events', async eventType => {
  const response = await POST(request({ action: 'create_event', group_id: 'group',
    event: { event_type: eventType, game_slug: 'wowforever' } }));
  expect(response.status).toBe(200);
  expect(insert).toHaveBeenCalled();
});

it('rejects removed choices on creation and WoW-only choices in other games', async () => {
  for (const eventType of ['siege', 'farming_glint', 'farming_materials', 'farming_gear', 'farming_other']) {
    expect((await POST(request({ action: 'create_event', group_id: 'group',
      event: { event_type: eventType, game_slug: 'wowforever' } }))).status).toBe(400);
  }
  expect((await POST(request({ action: 'create_event', group_id: 'group',
    event: { event_type: 'arena_pvp', game_slug: 'aoc' } }))).status).toBe(400);
  expect(insert).not.toHaveBeenCalled();
});

it('allows retaining a legacy type or choosing a new one, without changing games', async () => {
  expect((await POST(request({ action: 'update_event', group_id: 'group', id: 'event',
    updates: { title: 'Updated', event_type: 'farming_gear' } }))).status).toBe(200);
  expect((await POST(request({ action: 'update_event', group_id: 'group', id: 'event',
    updates: { event_type: 'dungeon' } }))).status).toBe(200);
  update.mockClear();
  expect((await POST(request({ action: 'update_event', group_id: 'group', id: 'event',
    updates: { event_type: 'farming_other' } }))).status).toBe(400);
  expect((await POST(request({ action: 'update_event', group_id: 'group', id: 'event',
    updates: { game_slug: 'aoc' } }))).status).toBe(400);
  expect(update).not.toHaveBeenCalled();
});

it('returns 409 game_not_enabled when a stale form creates an event for a removed game', async () => {
  singleError = { message: 'GAME_NOT_ENABLED' };
  const response = await POST(request({ action: 'create_event', group_id: 'group',
    event: { event_type: 'dungeon', game_slug: 'wowforever' } }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'This game is no longer enabled for the group', code: 'game_not_enabled' });
});

it('keeps other event insert failures as 500', async () => {
  singleError = { message: 'boom' };
  const response = await POST(request({ action: 'create_event', group_id: 'group',
    event: { event_type: 'dungeon', game_slug: 'wowforever' } }));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: 'Failed to create event', details: 'boom' });
});
