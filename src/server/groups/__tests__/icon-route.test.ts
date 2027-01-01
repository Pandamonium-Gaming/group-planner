/** @jest-environment node */

import { legacyGroupIconUpload, standaloneGroupIconRead, standaloneGroupIconUpload } from '../icon-route';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from '../icon-service';

jest.mock('@/server/auth/request-user', () => ({ getRequestUser: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../icon-service', () => ({
  getStandaloneGroupIcon: jest.fn(),
  putStandaloneGroupIcon: jest.fn(),
}));

const { getRequestUser } = jest.requireMock('@/server/auth/request-user') as { getRequestUser: jest.Mock };
const { getGroupPermissionsSnapshot } = jest.requireMock('@/server/permissions/group-permissions-service') as {
  getGroupPermissionsSnapshot: jest.Mock;
};
const { createClient } = jest.requireMock('@supabase/supabase-js') as { createClient: jest.Mock };
const mockRead = jest.mocked(getStandaloneGroupIcon);
const mockUpload = jest.mocked(putStandaloneGroupIcon);
const mockStorageUpload = jest.fn();
const mockStorageRemove = jest.fn();
const mockUpdateGroup = jest.fn();
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function request(formData: FormData, contentLength = '100', url = 'http://localhost/api/group/icon') {
  const result = new Request(url, {
    method: 'POST',
    body: formData,
    headers: { 'content-length': contentLength },
  });
  Object.defineProperty(result, 'nextUrl', { value: new URL(result.url) });
  return result as unknown as Parameters<typeof standaloneGroupIconUpload>[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  getRequestUser.mockResolvedValue({ id: 'signed-user' });
  getGroupPermissionsSnapshot.mockResolvedValue({ permissions: ['settings_edit'] });
  mockStorageUpload.mockResolvedValue({ error: null });
  mockStorageRemove.mockResolvedValue({ error: null });
  mockUpdateGroup.mockResolvedValue({
    data: { id: 'c0a80101-0000-4000-8000-000000000001' },
    error: null,
  });
  createClient.mockReturnValue({
    storage: {
      from: () => ({
        upload: mockStorageUpload,
        getPublicUrl: () => ({ data: { publicUrl: 'https://storage.example/group-icon.png' } }),
        remove: mockStorageRemove,
      }),
    },
    from: () => ({
      update: () => ({
        eq: () => ({ select: () => ({ maybeSingle: mockUpdateGroup }) }),
      }),
    }),
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (originalSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
  if (originalServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRoleKey;
  jest.restoreAllMocks();
});

it('uses only the signed-in identity and enforces the multipart upload contract', async () => {
  const form = new FormData();
  form.set('group_id', 'c0a80101-0000-4000-8000-000000000001');
  form.set('file', new File([new Uint8Array([137, 80, 78, 71])], 'icon.png', { type: 'image/png' }));
  mockUpload.mockResolvedValue({ success: true, url: '/api/group/icons?group_id=group&v=1' });

  const response = await standaloneGroupIconUpload(request(form));
  expect(response.status).toBe(200);
  expect(getRequestUser).toHaveBeenCalled();
  expect(mockUpload).toHaveBeenCalledWith(
    'signed-user',
    'c0a80101-0000-4000-8000-000000000001',
    expect.any(Buffer),
    'image/png',
  );
});

it('rejects anonymous, oversized and malformed uploads', async () => {
  getRequestUser.mockResolvedValueOnce(null);
  expect((await standaloneGroupIconUpload(request(new FormData()))).status).toBe(401);

  expect((await standaloneGroupIconUpload(request(new FormData(), String(6 * 1024 * 1024)))).status).toBe(413);

  const oversizedRequest = {
    url: 'http://localhost/api/group/icon',
    headers: new Headers({ 'content-type': 'multipart/form-data; boundary=test', 'content-length': '1' }),
    body: new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 64 * 1024 + 1)); },
      cancel() {},
    }),
  } as unknown as Parameters<typeof standaloneGroupIconUpload>[0];
  expect((await standaloneGroupIconUpload(oversizedRequest)).status).toBe(413);

  const missingFile = new FormData();
  missingFile.set('group_id', 'c0a80101-0000-4000-8000-000000000001');
  expect((await standaloneGroupIconUpload(request(missingFile))).status).toBe(400);
  expect(mockUpload).not.toHaveBeenCalled();
});

it('returns public icon bytes with safe image headers', async () => {
  mockRead.mockResolvedValue({ body: Buffer.from([1, 2, 3]), contentType: 'image/png' });
  const response = await standaloneGroupIconRead(request(
    new FormData(),
    '100',
    'http://localhost/api/group/icons?group_id=c0a80101-0000-4000-8000-000000000001&v=11111111-1111-4111-8111-111111111111',
  ));

  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('image/png');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('Cache-Control')).toContain('immutable');
});

it('authenticates, authorizes, and stores legacy uploads through the server API', async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const form = new FormData();
  form.set('group_id', 'c0a80101-0000-4000-8000-000000000001');
  form.set('file', new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'icon.png', { type: 'image/png' }));

  const response = await legacyGroupIconUpload(request(form));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true, url: 'https://storage.example/group-icon.png' });
  expect(getRequestUser).toHaveBeenCalled();
  expect(getGroupPermissionsSnapshot).toHaveBeenCalledWith('c0a80101-0000-4000-8000-000000000001', ['signed-user']);
  expect(mockStorageUpload).toHaveBeenCalledWith(expect.stringContaining('/icon/'), expect.any(Buffer), {
    contentType: 'image/png',
    upsert: false,
  });
  expect(mockUpdateGroup).toHaveBeenCalled();
});

it('rejects unauthorized and invalid legacy icon uploads before storage writes', async () => {
  const validForm = new FormData();
  validForm.set('group_id', 'c0a80101-0000-4000-8000-000000000001');
  validForm.set('file', new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'icon.png', { type: 'image/png' }));

  getRequestUser.mockResolvedValueOnce(null);
  expect((await legacyGroupIconUpload(request(validForm))).status).toBe(401);

  getGroupPermissionsSnapshot.mockResolvedValueOnce({ permissions: [] });
  expect((await legacyGroupIconUpload(request(validForm))).status).toBe(403);

  const invalidForm = new FormData();
  invalidForm.set('group_id', 'c0a80101-0000-4000-8000-000000000001');
  invalidForm.set('file', new File([new Uint8Array([1, 2, 3])], 'icon.png', { type: 'image/png' }));
  getGroupPermissionsSnapshot.mockResolvedValueOnce({ permissions: ['settings_edit'] });
  const invalidImageResponse = await legacyGroupIconUpload(request(invalidForm));
  expect(invalidImageResponse.status).toBe(400);
  expect(mockStorageUpload).not.toHaveBeenCalled();
});
