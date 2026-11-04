import { POST } from '../route';
import { submitStandaloneRecruitmentApplication } from '@/server/groups/public-service';
import { MemberRequestError } from '@/server/groups/member-request';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/server/groups/public-service', () => ({ submitStandaloneRecruitmentApplication: jest.fn() }));

const mockSubmit = jest.mocked(submitStandaloneRecruitmentApplication);
const originalBackend = process.env.APP_DATA_BACKEND;

function request(payload: unknown, contentLength = '100') {
  return {
    headers: new Headers({ 'content-length': contentLength }),
    json: async () => payload,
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

it('rejects oversized payloads and stays unavailable on the Supabase backend', async () => {
  expect((await POST(request({}, '40000'))).status).toBe(413);
  process.env.APP_DATA_BACKEND = 'supabase';
  expect((await POST(request({}))).status).toBe(501);
  expect(mockSubmit).not.toHaveBeenCalled();
});
