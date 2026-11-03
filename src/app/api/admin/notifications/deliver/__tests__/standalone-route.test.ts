import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET } from '../route';
import { processStandaloneAdminNotifications } from '@/server/admin-discord';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: () => 'postgres' }));
jest.mock('@/server/admin-discord', () => ({
  processAdminNotifications: jest.fn(),
  processStandaloneAdminNotifications: jest.fn(),
}));
const mockProcess = jest.mocked(processStandaloneAdminNotifications);
const request = (authorization?: string) => ({
  headers: new Headers(authorization ? { authorization } : {}),
}) as NextRequest;
const originalCronSecret = process.env.CRON_SECRET;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.CRON_SECRET = 'local-cron-secret';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  mockProcess.mockResolvedValue({ processed: 2, sent: 1 });
});
afterAll(() => {
  if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = originalCronSecret;
});

it('authenticates with the cron secret and runs the standalone worker without Supabase credentials', async () => {
  expect((await GET(request())).status).toBe(401);
  expect((await GET(request('Bearer wrong-secret'))).status).toBe(401);
  const response = await GET(request('Bearer local-cron-secret'));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ processed: 2, sent: 1 });
  expect(mockProcess).toHaveBeenCalledTimes(1);
  expect(createClient).not.toHaveBeenCalled();
});

it('refuses to run when the cron secret is not configured', async () => {
  delete process.env.CRON_SECRET;
  expect((await GET(request('Bearer local-cron-secret'))).status).toBe(503);
  expect(mockProcess).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});
