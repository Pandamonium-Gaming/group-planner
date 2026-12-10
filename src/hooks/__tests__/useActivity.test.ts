import { act, renderHook, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { useActivity } from '../useActivity';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

const mockApiFetch = jest.mocked(apiFetch);
const summaries = [{
  id: 'summary-one',
  group_id: 'group-one',
  user_id: 'user-one',
  total_activities_30d: 3,
  is_inactive: false,
  user: { display_name: 'Member One' },
}];
const alerts = [{
  id: 'alert-one',
  group_id: 'group-one',
  user_id: 'user-two',
  days_inactive: 40,
  is_acknowledged: false,
  user: { display_name: 'Inactive Member' },
}];

function response(payload: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: jest.fn().mockResolvedValue(payload),
  } as unknown as Response;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockApiFetch.mockResolvedValue(response({ summaries, alerts }));
});

it('loads group activity from the API and calculates inactive members', async () => {
  const { result } = renderHook(() => useActivity('group/one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.activitySummaries).toEqual(summaries);
  expect(result.current.inactivityAlerts).toEqual(alerts);
  expect(result.current.inactiveMemberCount).toBe(0);
  expect(mockApiFetch).toHaveBeenCalledWith(
    '/api/group/activity?group_id=group%2Fone',
    expect.objectContaining({ method: 'GET', credentials: 'include', cache: 'no-store' })
  );
});

it('logs activity and acknowledges alerts through the shared API client', async () => {
  mockApiFetch
    .mockResolvedValueOnce(response({ summaries, alerts }))
    .mockResolvedValueOnce(response({ id: 'activity-one' }))
    .mockResolvedValueOnce(response({ id: 'alert-one' }))
    .mockResolvedValueOnce(response({ summaries, alerts: [] }));
  const { result } = renderHook(() => useActivity('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  await act(async () => {
    await result.current.logActivity('character_update', 'Updated profile', 'character-one');
    await result.current.acknowledgeAlert('alert-one');
  });

  expect(mockApiFetch).toHaveBeenNthCalledWith(2, '/api/group/activity', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({
      action: 'log_activity',
      group_id: 'group-one',
      activity_type: 'character_update',
      description: 'Updated profile',
      character_id: 'character-one',
    }),
  }));
  expect(mockApiFetch).toHaveBeenNthCalledWith(3, '/api/group/activity', expect.objectContaining({
    body: JSON.stringify({ action: 'acknowledge_alert', group_id: 'group-one', alert_id: 'alert-one' }),
  }));
});

it('reports failed requests and rejects malformed snapshots', async () => {
  mockApiFetch.mockResolvedValueOnce(response({ error: 'Forbidden' }, false, 403));
  const { result } = renderHook(() => useActivity('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBe('Forbidden');

  mockApiFetch.mockResolvedValueOnce(response({ summaries: null, alerts: [] }));
  await act(async () => result.current.refresh());
  expect(result.current.error).toBe('Invalid activity response');
});

it('skips reads without a group and requires a group for mutations', async () => {
  const { result } = renderHook(() => useActivity(null));
  expect(result.current.loading).toBe(false);
  expect(mockApiFetch).not.toHaveBeenCalled();
  await expect(result.current.logActivity('login')).rejects.toThrow('No clan selected');
  await expect(result.current.acknowledgeAlert('alert-one')).rejects.toThrow('No clan selected');
});
