import type { NextApiRequest, NextApiResponse } from 'next';
import handler from '@/pages/api/sync/subscriber-ships';
import { runStandaloneShipMaintenance } from '../ship-maintenance';

jest.mock('../ship-maintenance', () => ({ runStandaloneShipMaintenance: jest.fn() }));
jest.mock('@/lib/supabaseAdmin', () => { throw new Error('Standalone maintenance must never load Supabase'); });

const original = { backend: process.env.APP_DATA_BACKEND, enabled: process.env.STANDALONE_SHIP_MAINTENANCE_ENABLED, secret: process.env.CRON_SECRET };
const mockRun = jest.mocked(runStandaloneShipMaintenance);
function response() {
  const status = jest.fn();
  const res: Partial<NextApiResponse> = { status, json: jest.fn(), setHeader: jest.fn() };
  status.mockReturnValue(res);
  return res as NextApiResponse;
}
const request = (authorization?: string) => ({ method: 'POST', headers: { authorization } }) as NextApiRequest;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.STANDALONE_SHIP_MAINTENANCE_ENABLED;
  process.env.CRON_SECRET = 'local-test-secret';
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const [key, value] of Object.entries({
    APP_DATA_BACKEND: original.backend, STANDALONE_SHIP_MAINTENANCE_ENABLED: original.enabled, CRON_SECRET: original.secret,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  jest.restoreAllMocks();
});

it('is disabled by default even with a valid cron credential', async () => {
  const res = response();
  await handler(request('Bearer local-test-secret'), res);
  expect(res.status).toHaveBeenCalledWith(503);
  expect(mockRun).not.toHaveBeenCalled();
});

it('cannot be enabled without a cron secret', async () => {
  process.env.STANDALONE_SHIP_MAINTENANCE_ENABLED = 'true';
  delete process.env.CRON_SECRET;
  const res = response();
  await handler(request(), res);
  expect(res.status).toHaveBeenCalledWith(503);
  expect(mockRun).not.toHaveBeenCalled();
});

it.each([undefined, 'Bearer wrong', 'local-test-secret'])('denies an invalid maintenance credential (%s)', async credential => {
  process.env.STANDALONE_SHIP_MAINTENANCE_ENABLED = 'true';
  const res = response();
  await handler(request(credential), res);
  expect(res.status).toHaveBeenCalledWith(401);
  expect(mockRun).not.toHaveBeenCalled();
});

it.each([true, false])('reports maintenance success=%s with the corresponding status', async success => {
  process.env.STANDALONE_SHIP_MAINTENANCE_ENABLED = 'true';
  mockRun.mockResolvedValue({ success, processed: 1, updated: success ? 1 : 0, failed: success ? 0 : 1, skipped: 0 });
  const res = response();
  await handler(request('Bearer local-test-secret'), res);
  expect(res.status).toHaveBeenCalledWith(success ? 200 : 500);
  expect(mockRun).toHaveBeenCalledTimes(1);
});

it('logs unexpected failures without exposing internal details or reporting success', async () => {
  process.env.STANDALONE_SHIP_MAINTENANCE_ENABLED = 'true';
  mockRun.mockRejectedValue(new Error('Private connection detail'));
  const res = response();
  await handler(request(`Bearer ${process.env.CRON_SECRET}`), res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Ship maintenance failed' });
  expect(console.error).toHaveBeenCalled();
});
