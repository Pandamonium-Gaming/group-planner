import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET } from '../route';
import { getDataBackend } from '@/server/data/backend';
import { processAdminNotifications, processStandaloneAdminNotifications } from '@/server/admin-discord';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/admin-discord', () => ({
  processAdminNotifications: jest.fn(),
  processStandaloneAdminNotifications: jest.fn(),
}));
const mockProcess = jest.mocked(processStandaloneAdminNotifications);
const request = (authorization?: string) => ({
  headers: new Headers(authorization ? { authorization } : {}),
}) as NextRequest;
const originalCronSecret = process.env.CRON_SECRET;
const originalEnabled = process.env.STANDALONE_ADMIN_NOTIFICATIONS_ENABLED;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getDataBackend).mockReturnValue('postgres');
  process.env.CRON_SECRET = 'local-cron-secret';
  process.env.STANDALONE_ADMIN_NOTIFICATIONS_ENABLED = 'true';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  mockProcess.mockResolvedValue({ processed: 2, sent: 1 });
});
afterAll(() => {
  if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = originalCronSecret;
  if (originalEnabled === undefined) delete process.env.STANDALONE_ADMIN_NOTIFICATIONS_ENABLED;
  else process.env.STANDALONE_ADMIN_NOTIFICATIONS_ENABLED = originalEnabled;
});

it('keeps standalone delivery disabled by default even with a valid cron credential', async () => {
  delete process.env.STANDALONE_ADMIN_NOTIFICATIONS_ENABLED;
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect((await GET(request('Bearer local-cron-secret'))).status).toBe(503);
    expect(mockProcess).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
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

it('preserves legacy delivery without the standalone opt-in', async () => {
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  jest.mocked(getDataBackend).mockReturnValue('supabase');
  delete process.env.STANDALONE_ADMIN_NOTIFICATIONS_ENABLED;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  jest.mocked(processAdminNotifications).mockResolvedValue({ processed: 0, sent: 0 });
  try {
    expect((await GET(request('Bearer local-cron-secret'))).status).toBe(200);
    expect(processAdminNotifications).toHaveBeenCalledTimes(1);
    expect(mockProcess).not.toHaveBeenCalled();
  } finally {
    if (originalUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
    if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
  }
});
