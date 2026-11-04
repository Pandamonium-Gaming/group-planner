import type { NextApiRequest, NextApiResponse } from 'next';
import handler from '@/pages/api/sync/achievements';
import { runStandaloneAchievementMaintenance } from '../achievement-service';
import { syncGroupAchievements } from '@/lib/achievementsSync';

jest.mock('../achievement-service', () => ({ runStandaloneAchievementMaintenance: jest.fn() }));
jest.mock('@/lib/supabaseAdmin', () => ({ __esModule: true, default: { from: jest.fn() } }));
jest.mock('@/lib/achievementsSync', () => ({ syncGroupAchievements: jest.fn() }));

const original = {
  backend: process.env.APP_DATA_BACKEND,
  enabled: process.env.STANDALONE_ACHIEVEMENT_SYNC_ENABLED,
  secret: process.env.CRON_SECRET,
};
const mockRun = jest.mocked(runStandaloneAchievementMaintenance);
const mockSupabaseFrom = jest.mocked(jest.requireMock('@/lib/supabaseAdmin').default.from);

function response() {
  const status = jest.fn();
  const res: Partial<NextApiResponse> = { status, json: jest.fn(), setHeader: jest.fn() };
  status.mockReturnValue(res);
  return res as NextApiResponse;
}

const request = (authorization?: string) => ({ method: 'GET', headers: { authorization } }) as NextApiRequest;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.STANDALONE_ACHIEVEMENT_SYNC_ENABLED;
  process.env.CRON_SECRET = 'local-test-secret';
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockSupabaseFrom.mockReturnValue({
    select: jest.fn().mockResolvedValue({ data: [{ id: 'legacy-group' }], error: null }),
  } as never);
  jest.mocked(syncGroupAchievements).mockResolvedValue(3);
});

afterEach(() => {
  for (const [key, value] of Object.entries({
    APP_DATA_BACKEND: original.backend,
    STANDALONE_ACHIEVEMENT_SYNC_ENABLED: original.enabled,
    CRON_SECRET: original.secret,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  jest.restoreAllMocks();
});

it('keeps standalone achievement maintenance disabled by default', async () => {
  const res = response();
  await handler(request('Bearer local-test-secret'), res);
  expect(res.status).toHaveBeenCalledWith(503);
  expect(mockRun).not.toHaveBeenCalled();
});

it('requires a cron secret and a matching bearer credential when enabled', async () => {
  process.env.STANDALONE_ACHIEVEMENT_SYNC_ENABLED = 'true';
  delete process.env.CRON_SECRET;
  const missingSecret = response();
  await handler(request(), missingSecret);
  expect(missingSecret.status).toHaveBeenCalledWith(503);

  process.env.CRON_SECRET = 'local-test-secret';
  const unauthorized = response();
  await handler(request('local-test-secret'), unauthorized);
  expect(unauthorized.status).toHaveBeenCalledWith(401);
  expect(mockRun).not.toHaveBeenCalled();
});

it('returns the standalone sync summary when an authorized cron runs', async () => {
  process.env.STANDALONE_ACHIEVEMENT_SYNC_ENABLED = 'true';
  mockRun.mockResolvedValue({ success: true, clans: 2, achievementsUpdated: 7 });
  const res = response();
  await handler(request('Bearer local-test-secret'), res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith({ success: true, clans: 2, achievementsUpdated: 7 });
  expect(mockRun).toHaveBeenCalledTimes(1);
});

it('reports service failures without exposing database errors', async () => {
  process.env.STANDALONE_ACHIEVEMENT_SYNC_ENABLED = 'true';
  mockRun.mockRejectedValue(new Error('Private database detail'));
  const res = response();
  await handler(request('Bearer local-test-secret'), res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Achievement sync failed' });
  expect(console.error).toHaveBeenCalled();
});

it('retains the Supabase cron path when the data backend is legacy', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  const res = response();
  await handler(request(), res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith({
    success: true, clans: 1, achievementsUpdated: 3,
  });
  expect(mockSupabaseFrom).toHaveBeenCalledWith('groups');
  expect(syncGroupAchievements).toHaveBeenCalledWith('legacy-group');
  expect(mockRun).not.toHaveBeenCalled();
});
