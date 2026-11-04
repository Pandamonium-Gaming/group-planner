/** @jest-environment node */

import { standaloneGroupIconRead, standaloneGroupIconUpload } from '../icon-route';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from '../icon-service';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('../icon-service', () => ({
  getStandaloneGroupIcon: jest.fn(),
  putStandaloneGroupIcon: jest.fn(),
}));

const { auth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(getStandaloneGroupIcon);
const mockUpload = jest.mocked(putStandaloneGroupIcon);

function request(formData: FormData, contentLength = '100') {
  const result = new Request('http://localhost/api/group/icons?group_id=c0a80101-0000-4000-8000-000000000001&v=11111111-1111-4111-8111-111111111111', {
    method: 'POST',
    body: formData,
    headers: { 'content-length': contentLength },
  });
  Object.defineProperty(result, 'nextUrl', { value: new URL(result.url) });
  return result as unknown as Parameters<typeof standaloneGroupIconUpload>[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  auth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('uses only the signed-in identity and enforces the multipart upload contract', async () => {
  const form = new FormData();
  form.set('group_id', 'c0a80101-0000-4000-8000-000000000001');
  form.set('file', new File([new Uint8Array([137, 80, 78, 71])], 'icon.png', { type: 'image/png' }));
  mockUpload.mockResolvedValue({ success: true, url: '/api/group/icons?group_id=group&v=1' });

  const response = await standaloneGroupIconUpload(request(form));
  expect(response.status).toBe(200);
  expect(mockUpload).toHaveBeenCalledWith(
    'signed-user',
    'c0a80101-0000-4000-8000-000000000001',
    expect.any(Buffer),
    'image/png',
  );
});

it('rejects anonymous, oversized and malformed uploads', async () => {
  auth.mockResolvedValueOnce(null);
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
  const response = await standaloneGroupIconRead(request(new FormData()));

  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('image/png');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('Cache-Control')).toContain('immutable');
});
