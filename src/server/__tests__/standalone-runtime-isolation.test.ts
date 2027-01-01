/** @jest-environment node */
import { NextRequest } from 'next/server';

jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue(null) }));
jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => { throw new Error('Standalone runtime attempted to initialize Supabase'); }),
}));
jest.mock('@/server/data/prisma', () => ({
  getPrisma: jest.fn(() => { throw new Error('Unauthenticated request attempted database access'); }),
}));

const originalEnvironment = { ...process.env };
const protectedRoutes = [
  'group/members', 'group/builds', 'group/events', 'group/games',
  'group/ships', 'group/ships-overview', 'group/permissions', 'group/settings',
  'group/parties', 'group/sieges', 'group/activity', 'group/freeholds',
  'group/caravans', 'group/citizenships', 'group/alliances', 'group/bank',
  'group/loot', 'group/character-transfer', 'group/admin-notifications',
  'group/webhook-logs', 'groups/mine', 'me/games', 'me/profile', 'migration-status',
  'discord', 'group/events/notify', 'group/icon',
] as const;

beforeEach(() => {
  process.env.APP_DATA_BACKEND = 'postgres';
  process.env.AUTH_STACK = 'v2';
  process.env.NEXT_PUBLIC_AUTH_STACK = 'v2';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

afterEach(() => { process.env = { ...originalEnvironment }; });

it.each(protectedRoutes)('%s rejects unsigned standalone requests without initializing Supabase', async route => {
  const method = ['group/builds', 'group/ships', 'discord', 'group/events/notify', 'group/icon'].includes(route)
    ? 'POST' : 'GET';
  const handlers: {
    GET?: (request: NextRequest) => Promise<Response>;
    POST?: (request: NextRequest) => Promise<Response>;
  } = await import(`@/app/api/${route}/route`);
  const handler = handlers[method];
  if (!handler) throw new Error(`Missing ${method} handler for ${route}`);
  const request = new NextRequest(
    `http://localhost/api/${route}?group_id=00000000-0000-0000-0000-000000000001&game_slug=wowforever`,
    { method },
  );
  const response = await handler(request);
  expect(response.status).toBe(401);
});
