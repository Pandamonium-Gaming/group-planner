import { act, renderHook, waitFor } from '@testing-library/react';
import { useAuth } from '../useAuth';

const mockStack = jest.fn();
const mockSession = jest.fn();
const mockSubscribe = jest.fn();
const mockApiFetch = jest.fn();
const mockFetch = jest.fn();
const originalFetch = global.fetch;

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => mockStack() }));
jest.mock('@/lib/auth', () => ({
  getSession: () => mockSession(),
  onAuthStateChange: (...args: unknown[]) => mockSubscribe(...args),
  signInWithDiscord: jest.fn(),
  signOut: jest.fn(),
}));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: (...args: unknown[]) => mockApiFetch(...args) }));
jest.mock('next-auth/react', () => ({ signIn: jest.fn(), signOut: jest.fn() }));

beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = mockFetch;
  mockStack.mockReturnValue('v1');
  mockSession.mockResolvedValue(null);
  mockSubscribe.mockResolvedValue({ subscription: { unsubscribe: jest.fn() } });
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it('uses only application session/profile APIs in v2 mode', async () => {
  mockStack.mockReturnValue('v2');
  mockFetch.mockResolvedValue({
    ok: true, json: async () => ({
      stack: 'v2', authenticated: true, user: { id: 'user-id', discordId: 'discord-id', displayName: 'Name' },
    }),
  });
  const profile = { id: 'user-id', display_name: 'Name', timezone: 'UTC' };
  mockApiFetch.mockResolvedValue({ ok: true, json: async () => ({ profile }) });
  const { result } = renderHook(() => useAuth());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.user?.id).toBe('user-id');
  expect(result.current.profile).toEqual(profile);
  expect(mockSession).not.toHaveBeenCalled();
  expect(mockSubscribe).not.toHaveBeenCalled();
});

it('releases a legacy subscription that resolves after unmount', async () => {
  let complete!: (value: { subscription: { unsubscribe: () => void } }) => void;
  mockSubscribe.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const unsubscribe = jest.fn();
  const { unmount } = renderHook(() => useAuth());
  unmount();
  await act(async () => { complete({ subscription: { unsubscribe } }); });
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('releases a legacy subscription that resolves before unmount', async () => {
  const unsubscribe = jest.fn();
  mockSubscribe.mockResolvedValue({ subscription: { unsubscribe } });
  const { result, unmount } = renderHook(() => useAuth());
  await waitFor(() => expect(result.current.loading).toBe(false));
  unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('logs session failures and finishes loading instead of leaving the UI blocked', async () => {
  const error = new Error('Legacy session unavailable');
  const log = jest.spyOn(console, 'error').mockImplementation();
  mockSession.mockRejectedValue(error);
  const { result } = renderHook(() => useAuth());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.user).toBeNull();
  expect(log).toHaveBeenCalledWith('Error fetching legacy session:', error);
});

it('logs subscription failures rather than rejecting an unhandled promise', async () => {
  const error = new Error('Subscription unavailable');
  const log = jest.spyOn(console, 'error').mockImplementation();
  mockSubscribe.mockRejectedValue(error);
  const { result } = renderHook(() => useAuth());
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(log).toHaveBeenCalledWith('Error subscribing to legacy auth changes:', error);
});
