/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/data/backend';
import { mutateStandaloneParty, readStandaloneParties } from '@/server/groups/party-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/groups/party-service', () => ({
  mutateStandaloneParty: jest.fn(), readStandaloneParties: jest.fn(),
}));

const mockAuth = jest.mocked(auth);
const mockBackend = jest.mocked(getDataBackend);
const mockRead = jest.mocked(readStandaloneParties);
const mockMutate = jest.mocked(mutateStandaloneParty);
const groupId = '11111111-1111-4111-8111-111111111111';
const request = (url = `http://localhost/api/group/parties?group_id=${groupId}`, body: unknown = {}) => ({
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

it('uses signed PostgreSQL identity for party reads and mutations', async () => {
  mockRead.mockResolvedValue([]);
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);
  expect((await POST(request('http://localhost/api/group/parties', { action: 'delete_party', group_id: groupId }))).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', { action: 'delete_party', group_id: groupId });
});

it('rejects anonymous calls and reports validation/service failures explicitly', async () => {
  mockAuth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  mockAuth.mockResolvedValue({ user: { id: 'signed-user' } });
  expect((await GET(request('http://localhost/api/group/parties'))).status).toBe(400);
  const malformed = request();
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
  expect(mockBackend).toHaveBeenCalled();
});

it('does not silently use the API while the legacy backend is selected', async () => {
  mockBackend.mockReturnValue('supabase');
  expect((await GET(request())).status).toBe(501);
  expect(mockRead).not.toHaveBeenCalled();
});
