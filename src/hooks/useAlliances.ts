'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { AllianceWithMembers } from '@/lib/types';

export interface AllianceData {
  name: string;
  description?: string;
  is_public?: boolean;
  max_guilds?: number;
}

interface UseAlliancesReturn {
  alliances: AllianceWithMembers[];
  myAlliance: AllianceWithMembers | null;
  loading: boolean;
  error: string | null;
  createAlliance: (data: AllianceData) => Promise<string>;
  updateAlliance: (id: string, data: Partial<AllianceData>) => Promise<void>;
  dissolveAlliance: (id: string) => Promise<void>;
  inviteGuild: (allianceId: string, groupId: string) => Promise<void>;
  respondToInvite: (memberId: string, accept: boolean) => Promise<void>;
  leaveAlliance: (allianceId: string) => Promise<void>;
  updateMemberPermissions: (memberId: string, canInvite: boolean, canCreateEvents: boolean) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useAlliances(groupId: string | null): UseAlliancesReturn {
  const [alliances, setAlliances] = useState<AllianceWithMembers[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async (body: Record<string, unknown>) => {
    const response = await apiFetch('/api/group/alliances', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from alliance API'); }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Alliance request failed (${response.status})`;
      throw new Error(message);
    }
    return payload;
  }, []);

  const fetchData = useCallback(async () => {
    if (!groupId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await apiFetch(`/api/group/alliances?group_id=${encodeURIComponent(groupId)}`, {
        credentials: 'include', cache: 'no-store',
      });
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from alliance API'); }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Failed to load alliances (${response.status})`;
        throw new Error(message);
      }
      if (!payload || typeof payload !== 'object' || !('alliances' in payload) || !Array.isArray(payload.alliances)) {
        throw new Error('Invalid alliance response');
      }
      setAlliances(payload.alliances as AllianceWithMembers[]);
    } catch (err) {
      console.error('Error fetching alliances:', err);
      setError(err instanceof Error ? err.message : 'Failed to load alliances');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  const myAlliance = alliances.find((a) =>
    a.members.some((m) => m.group_id === groupId && m.status === 'active')
  ) || null;

  const createAlliance = async (data: AllianceData): Promise<string> => {
    if (!groupId) throw new Error('No clan selected');

    const payload = await callApi({ action: 'create_alliance', group_id: groupId, alliance: data });
    if (!payload || typeof payload !== 'object' || !('id' in payload) || typeof payload.id !== 'string') {
      throw new Error('Invalid alliance creation response');
    }
    await fetchData();
    return payload.id;
  };

  const updateAlliance = async (id: string, data: Partial<AllianceData>) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_alliance', group_id: groupId, alliance_id: id, changes: data });
    await fetchData();
  };

  const dissolveAlliance = async (id: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'dissolve_alliance', group_id: groupId, alliance_id: id });
    await fetchData();
  };

  const inviteGuild = async (allianceId: string, targetClanId: string) => {
    if (!groupId) throw new Error('No clan selected');

    await callApi({
      action: 'invite_group', group_id: groupId,
      alliance_id: allianceId, target_group_id: targetClanId,
    });
    await fetchData();
  };

  const respondToInvite = async (membershipId: string, accept: boolean) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'respond_to_invite', group_id: groupId, member_id: membershipId, accept });
    await fetchData();
  };

  const leaveAlliance = async (allianceId: string) => {
    if (!groupId) throw new Error('No clan selected');

    await callApi({ action: 'leave_alliance', group_id: groupId, alliance_id: allianceId });
    await fetchData();
  };

  const updateMemberPermissions = async (membershipId: string, canInvite: boolean, canCreateEvents: boolean) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({
      action: 'update_member_permissions', group_id: groupId, member_id: membershipId,
      can_invite: canInvite, can_create_events: canCreateEvents,
    });
    await fetchData();
  };

  return {
    alliances,
    myAlliance,
    loading,
    error,
    createAlliance,
    updateAlliance,
    dissolveAlliance,
    inviteGuild,
    respondToInvite,
    leaveAlliance,
    updateMemberPermissions,
    refresh: fetchData,
  };
}
