/** @jest-environment node */
import { getSession } from '@/lib/auth';
import { getClientAuthStack } from '@/lib/authStack';
import { apiFetch } from '../apiFetch';

jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: jest.fn() }));

const mockGetSession = jest.mocked(getSession);
const mockGetClientAuthStack = jest.mocked(getClientAuthStack);
const originalFetch = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn().mockResolvedValue({} as Response);
});

afterEach(() => {
  global.fetch = originalFetch;
});

it('adds the current v1 Supabase access token as a bearer header', async () => {
  mockGetClientAuthStack.mockReturnValue('v1');
  mockGetSession.mockResolvedValue({ access_token: 'v1-token' } as never);

  await apiFetch('/api/group/members');

  const [, init] = (global.fetch as jest.Mock).mock.calls[0];
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer v1-token');
});

it('preserves an explicitly supplied authorization header', async () => {
  mockGetClientAuthStack.mockReturnValue('v1');
  mockGetSession.mockResolvedValue({ access_token: 'session-token' } as never);

  await apiFetch('/api/group/members', { headers: { Authorization: 'Bearer supplied-token' } });

  const [, init] = (global.fetch as jest.Mock).mock.calls[0];
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer supplied-token');
});

it('preserves headers from a Request without an init override', async () => {
  mockGetClientAuthStack.mockReturnValue('v1');
  mockGetSession.mockResolvedValue({ access_token: 'session-token' } as never);
  const request = new Request('https://example.test/api', {
    headers: { Authorization: 'Bearer supplied-token', 'Content-Type': 'application/json' },
  });

  await apiFetch(request);

  const [input, init] = (global.fetch as jest.Mock).mock.calls[0];
  expect(input).toBe(request);
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer supplied-token');
  expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
  expect(mockGetSession).not.toHaveBeenCalled();
});

it('honours an explicit Request header override before adding the session token', async () => {
  mockGetClientAuthStack.mockReturnValue('v1');
  mockGetSession.mockResolvedValue({ access_token: 'session-token' } as never);
  const request = new Request('https://example.test/api', {
    headers: { Authorization: 'Bearer original-token', 'Content-Type': 'application/json' },
  });

  await apiFetch(request, { headers: { 'X-Override': 'present' } });

  const headers = new Headers((global.fetch as jest.Mock).mock.calls[0][1].headers);
  expect(headers.get('Authorization')).toBe('Bearer session-token');
  expect(headers.get('Content-Type')).toBeNull();
  expect(headers.get('X-Override')).toBe('present');
});

it('does not request a Supabase session for Auth.js requests', async () => {
  mockGetClientAuthStack.mockReturnValue('v2');

  await apiFetch('/api/group/members');

  expect(mockGetSession).not.toHaveBeenCalled();
  expect(new Headers((global.fetch as jest.Mock).mock.calls[0][1].headers).has('Authorization')).toBe(false);
});
