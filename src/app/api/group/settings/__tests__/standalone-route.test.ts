/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { auth } from '@/auth';
import { createClient } from '@supabase/supabase-js';
import { mutateStandaloneSettings, readStandaloneSettings } from '@/server/groups/settings-service';
import { MemberRequestError } from '@/server/groups/member-request';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/authStack', () => ({ getServerAuthStack: () => 'v2' }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/settings-service', () => ({
  mutateStandaloneSettings: jest.fn(), readStandaloneSettings: jest.fn(),
}));
const originalBackend = process.env.APP_DATA_BACKEND;
const mockAuth = jest.mocked(auth);
const read = jest.mocked(readStandaloneSettings);
const mutate = jest.mocked(mutateStandaloneSettings);
const input = { action: 'update_group_fields', group_id: 'group', changes: { notify_on_events: true }, user_id: 'forged' };
const request = {
  nextUrl: new URL('http://localhost/api/group/settings?group_id=group&view=group_fields&fields=notify_on_events'),
  json: async () => input,
} as unknown as NextRequest;

beforeEach(() => {
  jest.resetAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  (mockAuth as jest.Mock).mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  jest.restoreAllMocks();
});

it('uses signed application identity for settings reads and writes without creating remote clients', async () => {
  read.mockResolvedValue({ fields: { notify_on_events: true } });
  mutate.mockResolvedValue({ success: true });
  expect((await GET(request)).status).toBe(200);
  expect(read).toHaveBeenCalledWith('signed-user', 'group', 'group_fields', 'notify_on_events');
  expect((await POST(request)).status).toBe(200);
  expect(mutate).toHaveBeenCalledWith('signed-user', input);
  expect(createClient).not.toHaveBeenCalled();
});

it('rejects anonymous requests and malformed JSON without remote fallback', async () => {
  (mockAuth as jest.Mock).mockResolvedValue(null);
  expect((await GET(request)).status).toBe(401);
  expect((await POST(request)).status).toBe(401);
  expect(read).not.toHaveBeenCalled();
  (mockAuth as jest.Mock).mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(request, 'json').mockRejectedValueOnce(new SyntaxError());
  expect((await POST(request)).status).toBe(400);
  expect(createClient).not.toHaveBeenCalled();
});

it('preserves explicit denials and game codes and hides unexpected database details', async () => {
  read.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await GET(request)).status).toBe(403);
  mutate.mockRejectedValue(new MemberRequestError(409, 'Game removed', 'game_not_enabled'));
  const conflict = await POST(request);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: 'game_not_enabled' });
  mutate.mockRejectedValue(new Error('private database details'));
  const failure = await POST(request);
  expect(failure.status).toBe(500);
  expect(await failure.json()).toEqual({ error: 'Settings request failed' });
  expect(createClient).not.toHaveBeenCalled();
});
