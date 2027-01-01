import { ReadableStream } from 'node:stream/web';
import { TextEncoder } from 'node:util';
import { POST } from '../route';
import {
  submitLegacyRecruitmentApplication,
  submitStandaloneRecruitmentApplication,
} from '@/server/groups/public-service';
import { MemberRequestError } from '@/server/groups/member-request';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/groups/public-service', () => ({
  submitLegacyRecruitmentApplication: jest.fn(),
  submitStandaloneRecruitmentApplication: jest.fn(),
}));

const mockSubmit = jest.mocked(submitStandaloneRecruitmentApplication);
const mockLegacySubmit = jest.mocked(submitLegacyRecruitmentApplication);
const originalBackend = process.env.APP_DATA_BACKEND;

function request(payload: unknown, contentLength?: string) {
  const headers = new Headers();
  if (contentLength !== undefined) headers.set('content-length', contentLength);
  const body = new TextEncoder().encode(JSON.stringify(payload));
  const chunks = Array.from({ length: Math.ceil(body.length / (16 * 1024)) }, (_, index) =>
    body.slice(index * 16 * 1024, (index + 1) * 16 * 1024));
  return {
    headers,
    body: new ReadableStream({
      start(controller) {
        chunks.forEach(chunk => controller.enqueue(chunk));
        controller.close();
      },
    }),
  } as Parameters<typeof POST>[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  jest.restoreAllMocks();
});

it('submits public applications on standalone PostgreSQL', async () => {
  mockSubmit.mockResolvedValue({ success: true });
  const response = await POST(request({ group_id: 'group-1' }));
  expect(response.status).toBe(201);
  expect(mockSubmit).toHaveBeenCalledWith({ group_id: 'group-1' });
  expect(mockLegacySubmit).not.toHaveBeenCalled();
});

it('accepts a multibyte body exactly at the byte limit across chunks', async () => {
  mockSubmit.mockResolvedValue({ success: true });
  const response = await POST(request({ message: 'é'.repeat(16_377) }));
  expect(response.status).toBe(201);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

it('returns 413 and logs when cancelling an oversized body fails', async () => {
  const cancellationError = new Error('cancel failed');
  const cancel = jest.fn().mockRejectedValue(cancellationError);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('x'.repeat(32 * 1024 + 1)));
    },
    cancel,
  });

  const response = await POST({
    headers: new Headers(),
    body,
  } as Parameters<typeof POST>[0]);

  expect(response.status).toBe(413);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledWith(
    '[recruitment-applications] Failed to cancel oversized request body:',
    cancellationError,
  );
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('submits public applications through the legacy backend service', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  mockLegacySubmit.mockResolvedValue({ success: true });
  const response = await POST(request({ group_id: 'group-1' }));
  expect(response.status).toBe(201);
  expect(mockLegacySubmit).toHaveBeenCalledWith({ group_id: 'group-1' });
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('returns domain errors and does not fall back when the standalone service fails', async () => {
  mockSubmit.mockRejectedValue(new MemberRequestError(409, 'Recruitment is closed'));
  expect((await POST(request({}))).status).toBe(409);

  mockSubmit.mockRejectedValue(new Error('database unavailable'));
  const failed = await POST(request({}));
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({ error: 'Failed to submit application' });
  expect(mockSubmit).toHaveBeenCalledTimes(2);
});

it('rejects oversized payloads and dispatches valid legacy requests', async () => {
  expect((await POST(request({}, '40000'))).status).toBe(413);
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockLegacySubmit).not.toHaveBeenCalled();

  expect((await POST(request({ message: 'x'.repeat(33 * 1024) }))).status).toBe(413);
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockLegacySubmit).not.toHaveBeenCalled();

  process.env.APP_DATA_BACKEND = 'supabase';
  mockLegacySubmit.mockResolvedValue({ success: true });
  expect((await POST(request({}))).status).toBe(201);
  expect(mockSubmit).not.toHaveBeenCalled();
});
