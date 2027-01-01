/** @jest-environment node */
import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET } from '@/app/api/group/loot/route';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/auth/request-user', () => ({
  getRequestUser: jest.fn().mockResolvedValue({ id: 'signed-user', discordId: null }),
}));
jest.mock('@/server/permissions/group-permissions-service', () => ({
  getGroupPermissionsSnapshot: jest.fn().mockResolvedValue({
    groupId: 'group-one', userId: 'signed-user', role: 'member', permissions: [],
  }),
}));

const originalEnvironment = { ...process.env };
afterEach(() => { process.env = { ...originalEnvironment }; });

it('orders the legacy loot leaderboard and history with stable tie-breakers', async () => {
  const ordersByTable: Record<string, Array<[string, { ascending?: boolean }]>> = {};
  process.env.APP_DATA_BACKEND = 'supabase';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  const from = jest.fn((table: string) => {
    const query = {
      select: jest.fn(),
      eq: jest.fn(),
      order: jest.fn(),
      limit: jest.fn(),
      maybeSingle: jest.fn().mockResolvedValue({
        data: { id: 'system-one', group_id: 'group-one', is_active: true },
        error: null,
      }),
      then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
      (ordersByTable[table] ??= []).push([column, options]);
      return query;
    });
    return query;
  });
  jest.mocked(createClient).mockReturnValue({ from } as never);
  const response = await GET(new NextRequest('http://localhost/api/group/loot?group_id=11111111-1111-4111-8111-111111111111'));
  expect(response.status).toBe(200);

  expect(ordersByTable).toEqual({
    dkp_points: [
      ['current_points', { ascending: false }],
      ['character_id', { ascending: true }],
    ],
    loot_history: [
      ['dropped_at', { ascending: false }],
      ['id', { ascending: true }],
    ],
  });
});
