/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { GET as publicGet } from '@/app/api/events/public/route';
import { mutateStandaloneEvent, readStandaloneEvents, readStandalonePublicEvents } from '@/server/groups/event-service';
import { MemberRequestError } from '@/server/groups/member-request';
import { createClient } from '@supabase/supabase-js';
jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/event-service', () => ({ mutateStandaloneEvent: jest.fn(), readStandaloneEvents: jest.fn(), readStandalonePublicEvents: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const backend = process.env.APP_DATA_BACKEND;
const body = { action: 'set_rsvp', group_id: 'group-one', event_id: 'event-one', user_id: 'forged' };
const request = { nextUrl: new URL('http://localhost/api/group/events?group_id=group-one&game_slug=wowforever'), json: async () => body } as unknown as NextRequest;
beforeEach(() => {
  jest.resetAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (backend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = backend;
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
