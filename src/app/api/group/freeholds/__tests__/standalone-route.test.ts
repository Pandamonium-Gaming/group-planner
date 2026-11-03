/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/data/backend';
import { mutateStandaloneFreehold, readStandaloneFreeholds } from '@/server/groups/freehold-service';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/groups/freehold-service', () => ({
  mutateStandaloneFreehold: jest.fn(), readStandaloneFreeholds: jest.fn(),
}));

const mockAuth = jest.mocked(auth);
const mockBackend = jest.mocked(getDataBackend);
const mockRead = jest.mocked(readStandaloneFreeholds);
const mockMutate = jest.mocked(mutateStandaloneFreehold);
const groupId = '11111111-1111-4111-8111-111111111111';
const request = (url = `http://localhost/api/group/freeholds?group_id=${groupId}`, body: unknown = {}) => ({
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

it('uses signed PostgreSQL identity for freehold reads and mutations', async () => {
  mockRead.mockResolvedValue({ freeholds: [], myFreeholdId: null });
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', groupId);
  const body = { action: 'delete_freehold', group_id: groupId, freehold_id: 'freehold-id', owner_id: 'forged-user' };
  expect((await POST(request('http://localhost/api/group/freeholds', body))).status).toBe(200);
  expect(mockMutate).toHaveBeenCalledWith('signed-user', body);
});

it('rejects anonymous calls and malformed requests explicitly', async () => {
  mockAuth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  mockAuth.mockResolvedValue({ user: { id: 'signed-user' } });
  expect((await GET(request('http://localhost/api/group/freeholds'))).status).toBe(400);
  const malformed = request('http://localhost/api/group/freeholds');
  malformed.json = async () => { throw new SyntaxError('invalid'); };
  expect((await POST(malformed)).status).toBe(400);
  mockRead.mockRejectedValue(new Error('database details'));
  expect((await GET(request())).status).toBe(500);
});

it('does not silently use the API while the legacy backend is selected', async () => {
  mockBackend.mockReturnValue('supabase');
  expect((await GET(request())).status).toBe(501);
  expect(mockRead).not.toHaveBeenCalled();
});
