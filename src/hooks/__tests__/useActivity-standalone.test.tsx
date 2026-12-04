import { act, renderHook, waitFor } from '@testing-library/react';
import { useActivity } from '../useActivity';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({
  supabase: { from: jest.fn(), auth: { getUser: jest.fn() } },
}));

const groupId = '11111111-1111-4111-8111-111111111111';
const alertId = '22222222-2222-4222-8222-222222222222';
const mockFetch = jest.fn();
const summaries = [{
  id: 'summary-id', group_id: groupId, user_id: 'signed-user', last_activity_at: '2026-11-03T00:00:00.000Z',
  events_attended_30d: 2, sieges_attended_30d: 1, caravans_escorted_30d: 0, bank_deposits_30d: 0,
  total_activities_30d: 5, current_streak_days: 2, longest_streak_days: 4, is_inactive: false,
  inactive_since: null, last_calculated_at: '2026-11-03T00:00:00.000Z', user: { display_name: 'Member One' },
}];
const alerts = [{
  id: alertId, group_id: groupId, user_id: 'target-user', days_inactive: 40, alert_level: 'warning',
  is_acknowledged: false, acknowledged_by: null, acknowledged_at: null,
  created_at: '2026-11-03T00:00:00.000Z', user: { display_name: 'Inactive Member' },
}];
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (_input: string, init?: RequestInit) => {
    if (init?.method === 'GET') return jsonResponse({ summaries, alerts });
    return jsonResponse({ success: true });
  });
});

it('loads and mutates activity through the signed API without querying Supabase', async () => {
  const { result } = renderHook(() => useActivity(groupId));
  await waitFor(() => expect(result.current.activitySummaries).toHaveLength(1));
  expect(result.current.inactivityAlerts).toHaveLength(1);
  expect(result.current.activitySummaries[0].user?.display_name).toBe('Member One');
  expect(result.current.inactivityAlerts[0].user?.display_name).toBe('Inactive Member');
  expect(result.current.inactiveMemberCount).toBe(0);

  await act(async () => {
    await result.current.logActivity('character_update', 'Updated profile', '33333333-3333-4333-8333-333333333333');
    await result.current.acknowledgeAlert(alertId);
  });
  const actions = mockFetch.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)).action);
  expect(actions).toEqual(['log_activity', 'acknowledge_alert']);
  expect(mockFetch).toHaveBeenCalledWith(
    `/api/group/activity?group_id=${groupId}`,
    expect.objectContaining({ method: 'GET', credentials: 'include', cache: 'no-store' })
  );
  expect(supabase.from).not.toHaveBeenCalled();
  expect(supabase.auth.getUser).not.toHaveBeenCalled();
});
