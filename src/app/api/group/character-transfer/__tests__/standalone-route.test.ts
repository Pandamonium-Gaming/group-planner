import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { createClient } from '@supabase/supabase-js';
import { exportStandaloneCharacterTransfer, importStandaloneCharacterTransfer } from '@/server/groups/character-transfer-service';
jest.mock('next/server', () => {
  class Response {
    status: number;
    headers: Headers;
    constructor(private body: string, init?: ResponseInit) {
      this.status = init?.status ?? 200;
      this.headers = new Headers(init?.headers);
    }
    async json() { return JSON.parse(this.body); }
    async text() { return this.body; }
    static json(body: unknown, init?: ResponseInit) { return new Response(JSON.stringify(body), init); }
  }
  return { NextResponse: Response };
});
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: () => 'postgres' }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/character-transfer-service', () => ({
  exportStandaloneCharacterTransfer: jest.fn(), importStandaloneCharacterTransfer: jest.fn(),
}));
const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockExport = jest.mocked(exportStandaloneCharacterTransfer);
const mockImport = jest.mocked(importStandaloneCharacterTransfer);
const groupId = '11111111-1111-4111-8111-111111111111';
const document = { format: 'group-planner-characters', version: 1, game_slug: 'aoc', exported_at: '2026-11-03T00:00:00Z', characters: [] };
const request = (body?: string) => ({
  url: `http://localhost/api/group/character-transfer?group_id=${groupId}&game_slug=aoc`,
  headers: new Headers(),
  text: async () => body ?? JSON.stringify({ document }),
}) as NextRequest;
beforeEach(() => {
  jest.clearAllMocks();
  auth.mockResolvedValue({ user: { id: 'signed-admin' } });
  mockExport.mockResolvedValue(document as never);
  mockImport.mockResolvedValue({ token: 'preview-token', create_count: 1, update_count: 0, warnings: [] });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
it('uses signed Auth.js identity for exports and never creates a Supabase client', async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-disposition')).toContain('characters-aoc.json');
  expect(JSON.parse(await response.text())).toEqual(document);
  expect(mockExport).toHaveBeenCalledWith('signed-admin', groupId, 'aoc');
  expect(createClient).not.toHaveBeenCalled();
  auth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
});
it('validates explicit preview and confirmation before calling the transaction service', async () => {
  expect((await POST(request(JSON.stringify({ document })))).status).toBe(200);
  expect(mockImport).toHaveBeenLastCalledWith('signed-admin', groupId, 'aoc', expect.objectContaining({
    format: 'group-planner-characters', characters: [],
  }), false, null);
  mockImport.mockClear();
  expect((await POST(request(JSON.stringify({ document, apply: true, token: 'preview-token' })))).status).toBe(400);
  expect(mockImport).not.toHaveBeenCalled();
  expect((await POST(request(JSON.stringify({ document: { ...document, game_slug: 'wowforever' } })))).status).toBe(400);
  expect(mockImport).not.toHaveBeenCalled();
  const applied = await POST(request(JSON.stringify({ document, apply: true, token: 'preview-token', confirmation: 'IMPORT' })));
  expect(applied.status).toBe(200);
  expect(mockImport).toHaveBeenCalledWith('signed-admin', groupId, 'aoc', expect.any(Object), true, 'preview-token');
  expect((await POST(request('{'))).status).toBe(400);
  expect((await POST(request('x'.repeat(2 * 1024 * 1024 + 1)))).status).toBe(413);
  expect(createClient).not.toHaveBeenCalled();
});
it('surfaces authorization and stale-preview conflicts without exposing database errors', async () => {
  const { MemberRequestError } = jest.requireActual('@/server/groups/member-request') as typeof import('@/server/groups/member-request');
  mockExport.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await GET(request())).status).toBe(403);
  mockImport.mockRejectedValue(new MemberRequestError(409, 'Import preview is stale'));
  const response = await POST(request(JSON.stringify({ document })));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'Import preview is stale' });
});
