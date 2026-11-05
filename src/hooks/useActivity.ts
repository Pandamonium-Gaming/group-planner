'use client';

import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { getClientAuthStack } from '@/lib/authStack';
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
  const canUseV2Api = getClientAuthStack() === 'v2';

  const callApi = useCallback(async (body: Record<string, unknown>) => {
    const response = await fetch('/api/group/activity', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from activity API'); }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Activity request failed (${response.status})`;
      throw new Error(message);
    }
  }, []);

  const fetchData = useCallback(async () => {
    if (!groupId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      if (canUseV2Api) {
        const response = await fetch(`/api/group/activity?group_id=${encodeURIComponent(groupId)}`, {
          credentials: 'include', cache: 'no-store',
        });
        let payload: unknown;
        try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from activity API'); }
        if (!response.ok) {
          const message = payload && typeof payload === 'object' && 'error' in payload
            && typeof payload.error === 'string' ? payload.error : `Failed to load activity (${response.status})`;
          throw new Error(message);
        }
        if (!payload || typeof payload !== 'object' || !('summaries' in payload) || !('alerts' in payload)
          || !Array.isArray(payload.summaries) || !Array.isArray(payload.alerts)) {
          throw new Error('Invalid activity response');
        }
        setActivitySummaries(payload.summaries as ActivitySummaryWithUser[]);
        setInactivityAlerts(payload.alerts as InactivityAlertWithUser[]);
        return;
      }

      // Fetch activity summaries
      const { data: summaries, error: summaryError } = await supabase
        .from('member_activity_summary')
        .select('*')
        .eq('group_id', groupId)
        .order('total_activities_30d', { ascending: false })
        .order('user_id', { ascending: true });

      if (summaryError) throw summaryError;
      setActivitySummaries((summaries || []) as ActivitySummaryWithUser[]);

      // Fetch unacknowledged alerts
      const { data: alerts, error: alertError } = await supabase
        .from('inactivity_alerts')
        .select('*')
        .eq('group_id', groupId)
        .eq('is_acknowledged', false)
        .order('days_inactive', { ascending: false })
        .order('id', { ascending: true });

      if (alertError) throw alertError;
      setInactivityAlerts((alerts || []) as InactivityAlertWithUser[]);
    } catch (err) {
      console.error('Error fetching activity:', err);
      setError(err instanceof Error ? err.message : 'Failed to load activity');
    } finally {
      setLoading(false);
    }
  }, [canUseV2Api, groupId]);

  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  const inactiveMemberCount = activitySummaries.filter((s) => s.is_inactive).length;

  const logActivity = async (type: ActivityType, description?: string, characterId?: string) => {
    if (!groupId) throw new Error('No clan selected');

    if (canUseV2Api) {
      await callApi({
        action: 'log_activity', group_id: groupId, activity_type: type,
        description, character_id: characterId,
      });
      return;
    }

    const { data: { user } } = await supabase.auth.getUser();

    const { error: insertError } = await supabase
      .from('activity_log')
      .insert({
        group_id: groupId,
        user_id: user?.id,
        character_id: characterId,
        activity_type: type,
        description,
      });

    if (insertError) throw insertError;
  };

  const acknowledgeAlert = async (alertId: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'acknowledge_alert', group_id: groupId, alert_id: alertId });
      await fetchData();
      return;
    }
    const { data: { user } } = await supabase.auth.getUser();

    const { error: updateError } = await supabase
      .from('inactivity_alerts')
      .update({
        is_acknowledged: true,
        acknowledged_by: user?.id,
        acknowledged_at: new Date().toISOString(),
      })
      .eq('id', alertId);

    if (updateError) throw updateError;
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
