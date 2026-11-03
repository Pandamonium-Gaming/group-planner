/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/data/backend';
import {
  acknowledgeStandaloneInactivityAlert,
  logStandaloneActivity,
  readStandaloneActivity,
} from '@/server/groups/activity-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/groups/activity-service', () => ({
  acknowledgeStandaloneInactivityAlert: jest.fn(),
  logStandaloneActivity: jest.fn(),
  readStandaloneActivity: jest.fn(),
}));

const mockAuth = jest.mocked(auth);
const mockBackend = jest.mocked(getDataBackend);
const mockRead = jest.mocked(readStandaloneActivity);
const mockLog = jest.mocked(logStandaloneActivity);
const mockAcknowledge = jest.mocked(acknowledgeStandaloneInactivityAlert);
const groupId = '11111111-1111-4111-8111-111111111111';
const request = (url = `http://localhost/api/group/activity?group_id=${groupId}`, body: unknown = {}) => ({
  nextUrl: new URL(url),
  json: async () => body,
}) as NextRequest;

beforeEach(() => {
  jest.clearAllMocks();
  mockBackend.mockReturnValue('postgres');
  mockAuth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('uses signed PostgreSQL identity for reads, logging and acknowledgements', async () => {
  mockRead.mockResolvedValue({ summaries: [], alerts: [] });
  mockLog.mockResolvedValue({ id: 'activity-id' });
  mockAcknowledge.mockResolvedValue({ id: 'alert-id' });
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);

  const logged = { action: 'log_activity', group_id: groupId, user_id: 'forged-user', activity_type: 'login' };
  expect((await POST(request('http://localhost/api/group/activity', logged))).status).toBe(200);
  expect(mockLog).toHaveBeenCalledWith('signed-user', logged);

  const acknowledged = { action: 'acknowledge_alert', group_id: groupId, alert_id: '22222222-2222-4222-8222-222222222222' };
  expect((await POST(request('http://localhost/api/group/activity', acknowledged))).status).toBe(200);
  expect(mockAcknowledge).toHaveBeenCalledWith('signed-user', groupId, acknowledged.alert_id);
});

it('rejects anonymous calls and malformed requests explicitly', async () => {
  mockAuth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  mockAuth.mockResolvedValue({ user: { id: 'signed-user' } });
  expect((await GET(request('http://localhost/api/group/activity'))).status).toBe(400);
  expect((await POST(request('http://localhost/api/group/activity', { action: 'unknown' }))).status).toBe(400);
  const malformed = request('http://localhost/api/group/activity');
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
});

it('does not use the API while the legacy backend is selected', async () => {
  mockBackend.mockReturnValue('supabase');
  expect((await GET(request())).status).toBe(501);
  expect(mockRead).not.toHaveBeenCalled();
});
