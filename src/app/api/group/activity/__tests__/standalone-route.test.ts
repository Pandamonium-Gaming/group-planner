/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import {
  acknowledgeStandaloneInactivityAlert,
  logStandaloneActivity,
  readStandaloneActivity,
} from '@/server/groups/activity-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/groups/activity-service', () => ({
  acknowledgeStandaloneInactivityAlert: jest.fn(),
  logStandaloneActivity: jest.fn(),
  readStandaloneActivity: jest.fn(),
}));

const mockRequestUser = jest.mocked(getRequestUser);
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
  mockRequestUser.mockResolvedValue({
    id: 'signed-user', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('uses signed PostgreSQL identity for reads, logging and acknowledgements', async () => {
  mockRead.mockResolvedValue({ summaries: [], alerts: [] });
  mockLog.mockResolvedValue({
    id: 'activity-id', group_id: groupId, user_id: 'signed-user', character_id: null,
    activity_type: 'login', description: null, created_at: null,
    related_event_id: null, related_siege_id: null, related_caravan_id: null,
  });
  mockAcknowledge.mockResolvedValue({
    id: 'alert-id', group_id: groupId, user_id: 'signed-user', days_inactive: 30,
    alert_level: 'warning', created_at: null, is_acknowledged: true,
    acknowledged_by: 'signed-user', acknowledged_at: new Date(),
  });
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
  mockRequestUser.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  mockRequestUser.mockResolvedValue({
    id: 'signed-user', discordId: null, displayName: null, discordUsername: null, discordAvatar: null,
  });
  expect((await GET(request('http://localhost/api/group/activity'))).status).toBe(400);
  expect((await POST(request('http://localhost/api/group/activity', { action: 'unknown' }))).status).toBe(400);
  const malformed = request('http://localhost/api/group/activity');
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
});
