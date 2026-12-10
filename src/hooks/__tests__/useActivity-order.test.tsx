import { renderHook, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { useActivity } from '../useActivity';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

it('preserves the server-defined ordering for summaries and alerts', async () => {
  const summaries = [
    { user_id: 'user-b', total_activities_30d: 10 },
    { user_id: 'user-a', total_activities_30d: 10 },
  ];
  const alerts = [
    { id: 'alert-b', days_inactive: 30 },
    { id: 'alert-a', days_inactive: 30 },
  ];
  jest.mocked(apiFetch).mockResolvedValue({
    ok: true,
    json: async () => ({ summaries, alerts }),
  } as Response);

  const { result } = renderHook(() => useActivity('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.activitySummaries).toEqual(summaries);
  expect(result.current.inactivityAlerts).toEqual(alerts);
});
