import { renderHook, waitFor } from '@testing-library/react';
import { useViewerTimezone } from '../useViewerTimezone';

let profile: { timezone: string | null } | null = null;
let user: { id: string } | null = null;
jest.mock('@/components/auth/AuthProvider', () => ({ useAuthContext: () => ({ profile, user }) }));

afterEach(() => {
  jest.restoreAllMocks();
  profile = null;
  user = null;
});

it('uses the saved timezone rather than the device timezone', () => {
  profile = { timezone: 'Asia/Tokyo' };
  user = { id: 'player' };
  const { result } = renderHook(() => useViewerTimezone());
  expect(result.current).toBe('Asia/Tokyo');
});

it('does not use the device timezone when a signed-in profile has no known timezone', () => {
  user = { id: 'player' };
  profile = { timezone: null };
  const { result } = renderHook(() => useViewerTimezone());
  expect(result.current).toBeNull();
});

it('uses the device timezone for an anonymous visitor', async () => {
  const actual = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { result } = renderHook(() => useViewerTimezone());
  await waitFor(() => expect(result.current).toBe(actual));
});
