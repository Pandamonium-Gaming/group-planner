'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import {
  MemberActivitySummary,
  InactivityAlert,
  ActivityType,
} from '@/lib/types';

type ActivitySummaryWithUser = MemberActivitySummary & { user?: { display_name: string | null } | null };
type InactivityAlertWithUser = InactivityAlert & { user?: { display_name: string | null } | null };

interface UseActivityReturn {
  activitySummaries: ActivitySummaryWithUser[];
  inactivityAlerts: InactivityAlertWithUser[];
  inactiveMemberCount: number;
  loading: boolean;
  error: string | null;
  logActivity: (type: ActivityType, description?: string, characterId?: string) => Promise<void>;
  acknowledgeAlert: (alertId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useActivity(groupId: string | null): UseActivityReturn {
  const [activitySummaries, setActivitySummaries] = useState<MemberActivitySummary[]>([]);
  const [inactivityAlerts, setInactivityAlerts] = useState<InactivityAlert[]>([]);
  const [loading, setLoading] = useState(() => groupId !== null);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async (body?: Record<string, unknown>) => {
    const response = await apiFetch(body ? '/api/group/activity' : `/api/group/activity?group_id=${encodeURIComponent(groupId || '')}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'include',
      cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from activity API'); }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Activity request failed (${response.status})`;
      throw new Error(message);
    }
    return payload;
  }, [groupId]);

  const fetchData = useCallback(async () => {
    if (!groupId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const payload = await callApi() as { summaries?: unknown; alerts?: unknown };
      if (!Array.isArray(payload.summaries) || !Array.isArray(payload.alerts)) {
        throw new Error('Invalid activity response');
      }
      setActivitySummaries(payload.summaries as ActivitySummaryWithUser[]);
      setInactivityAlerts(payload.alerts as InactivityAlertWithUser[]);
    } catch (err) {
      console.error('Error fetching activity:', err);
      setError(err instanceof Error ? err.message : 'Failed to load activity');
    } finally {
      setLoading(false);
    }
  }, [callApi, groupId]);

  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  const inactiveMemberCount = activitySummaries.filter((s) => s.is_inactive).length;

  const logActivity = async (type: ActivityType, description?: string, characterId?: string) => {
    if (!groupId) throw new Error('No clan selected');

    await callApi({
      action: 'log_activity', group_id: groupId, activity_type: type,
      description, character_id: characterId,
    });
  };

  const acknowledgeAlert = async (alertId: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'acknowledge_alert', group_id: groupId, alert_id: alertId });
    await fetchData();
  };

  return {
    activitySummaries,
    inactivityAlerts,
    inactiveMemberCount,
    loading,
    error,
    logActivity,
    acknowledgeAlert,
    refresh: fetchData,
  };
}
