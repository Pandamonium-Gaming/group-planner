/** @jest-environment node */
import type { NextRequest } from 'next/server';
import { DELETE, GET } from '../route';
import { GAMES } from '@/lib/games';

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status || 200, json: async () => body,
    }),
  },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const { createClient } = jest.requireMock('@supabase/supabase-js') as { createClient: jest.Mock };

const groupId = '00000000-0000-4000-8000-000000000001';
const rpc = jest.fn();
const getUser = jest.fn();
const gameOrderCalls: Array<[string, { ascending?: boolean }?]> = [];
let role: string | null;
let membershipError: { message: string } | null;
let membershipUser: unknown;

const client = {
  rpc,
  auth: { getUser },
  from: () => {
    const query = {
      select: (): object => query,
      eq: (column: string, value: unknown): object => {
        if (column === 'user_id') membershipUser = value;
        return query;
      },
      order: (column: string, options?: { ascending?: boolean }): object => {
        gameOrderCalls.push([column, options]);
        return query;
      },
      maybeSingle: async () => ({ data: role && { role }, error: membershipError }),
      then: (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
        resolve({ data: [], error: null }),
    };
    return query;
  },
};

function request(body: unknown, headers: Record<string, string> = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    url: `http://localhost/api/group/games?group_id=${groupId}`,
    json: async () => body,
    headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
  } as unknown as NextRequest;
}

const valid = { groupId, gameSlug: 'starcitizen', confirmName: 'Star Citizen' };

beforeEach(() => {
  jest.resetAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  process.env.AUTH_STACK = 'v2';
  createClient.mockReturnValue(client);
  auth.mockResolvedValue({ user: { id: 'admin-1' } });
  getUser.mockResolvedValue({ data: { user: null }, error: { message: 'invalid token' } });
  rpc.mockResolvedValue({ error: null });
  role = 'admin';
  membershipError = null;
  membershipUser = undefined;
  gameOrderCalls.length = 0;
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET /api/group/games', () => {
  it('reports membership lookup failures instead of treating them as denied membership', async () => {
    membershipError = { message: 'database unavailable' };

    const response = await GET(request({}));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to verify membership' });
    expect(console.error).toHaveBeenCalledWith(
      '[games] Failed to verify group membership:',
      membershipError
    );
  });

  it('continues to reject pending members', async () => {
    role = 'pending';

    const response = await GET(request({}));

    expect(response.status).toBe(403);
  });

  it('orders game configuration by creation time and then ID', async () => {
    const response = await GET(request({}));

    expect(response.status).toBe(200);
    expect(gameOrderCalls).toEqual([
      ['created_at', { ascending: true }],
      ['id', { ascending: true }],
    ]);
  });
});

describe('DELETE /api/group/games', () => {
  it('deletes through the RPC with the registry name and session user', async () => {
    const response = await DELETE(request({ ...valid, confirmName: 'Star Citizen' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith('delete_group_game', {
      p_group_id: groupId,
      p_game_slug: 'starcitizen',
      p_confirm_name: 'Star Citizen',
      p_expected_name: GAMES.starcitizen.name,
      p_actor_id: 'admin-1',
    });
  });

  it('ignores any expected name the client sends', async () => {
    await DELETE(request({ ...valid, confirmName: 'Wrong', expectedName: 'Wrong' }));
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_confirm_name: 'Wrong', p_expected_name: GAMES.starcitizen.name });
  });

  it('rejects unauthenticated requests', async () => {
    auth.mockResolvedValue(null);
    const response = await DELETE(request(valid));
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe('unauthorized');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('checks membership for the v2 session user', async () => {
    const response = await DELETE(request(valid));
    expect(response.status).toBe(200);
    expect(membershipUser).toBe('admin-1');
    expect(getUser).not.toHaveBeenCalled();
  });

  it('authenticates a v1 (Supabase) admin through the bearer token', async () => {
    delete process.env.AUTH_STACK;
    auth.mockResolvedValue(null);
    getUser.mockResolvedValue({ data: { user: { id: 'v1-admin' } }, error: null });
    const response = await DELETE(request(valid, { Authorization: 'Bearer v1-access-token' }));
    expect(response.status).toBe(200);
    expect(getUser).toHaveBeenCalledWith('v1-access-token');
    expect(membershipUser).toBe('v1-admin');
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_actor_id: 'v1-admin' });
  });

  it('rejects a v1 bearer token Supabase does not accept', async () => {
    delete process.env.AUTH_STACK;
    auth.mockResolvedValue(null);
    const response = await DELETE(request(valid, { Authorization: 'Bearer forged' }));
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe('unauthorized');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects a v1 non-admin bearer user with game_forbidden', async () => {
    delete process.env.AUTH_STACK;
    auth.mockResolvedValue(null);
    getUser.mockResolvedValue({ data: { user: { id: 'v1-member' } }, error: null });
    role = 'member';
    const response = await DELETE(request(valid, { Authorization: 'Bearer v1-access-token' }));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('game_forbidden');
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(['member', 'officer', 'trial'])('rejects the %s role before the RPC', async (memberRole) => {
    role = memberRole;
    const response = await DELETE(request(valid));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('game_forbidden');
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ gameSlug: 'starcitizen', confirmName: 'x' }],
    [{ groupId, confirmName: 'x' }],
    [{ groupId, gameSlug: 'starcitizen' }],
    [{ groupId, gameSlug: 'starcitizen', confirmName: 42 }],
  ])('returns 400 for missing fields %#', async (body) => {
    const response = await DELETE(request(body));
    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('returns 404 game_not_found for a slug missing from the registry', async () => {
    const response = await DELETE(request({ ...valid, gameSlug: 'nonexistent' }));
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('game_not_found');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('deletes an archived ror game using the registry name', async () => {
    const response = await DELETE(request({ groupId, gameSlug: 'ror', confirmName: 'x' }));
    expect(response.status).toBe(200);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_game_slug: 'ror', p_expected_name: GAMES.ror.name });
  });

  it.each(['toString', '__proto__', 'constructor'])('rejects prototype slug %s without the RPC', async (slug) => {
    const response = await DELETE(request({ ...valid, gameSlug: slug }));
    expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_ADMIN', 403, 'game_forbidden'],
    ['GAME_NOT_FOUND', 404, 'game_not_found'],
    ['GAME_NOT_ARCHIVED', 409, 'game_not_archived'],
    ['CONFIRMATION_MISMATCH', 400, 'game_confirmation'],
    ['LAST_GAME', 409, 'game_last'],
  ])('maps %s to %i', async (message, status, code) => {
    rpc.mockResolvedValue({ error: { code: 'P0001', message } });
    const response = await DELETE(request(valid));
    expect(response.status).toBe(status);
    const body = await response.json();
    expect(typeof body.error).toBe('string');
    expect(body.code).toBe(code);
  });

  it('returns 500 game_delete without leaking the raw error', async () => {
    rpc.mockResolvedValue({ error: { code: 'XX000', message: 'relation secret_table exploded' } });
    const response = await DELETE(request(valid));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.code).toBe('game_delete');
    expect(JSON.stringify(body)).not.toContain('secret_table');
    expect(console.error).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('secret_table'));
  });
});
