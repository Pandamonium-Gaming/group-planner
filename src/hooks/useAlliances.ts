'use client';

import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { getClientAuthStack } from '@/lib/authStack';
import { AllianceWithMembers, AllianceStatus } from '@/lib/types';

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
  const canUseV2Api = getClientAuthStack() === 'v2';

  const callApi = useCallback(async (body: Record<string, unknown>) => {
    const response = await fetch('/api/group/alliances', {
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
      if (canUseV2Api) {
        const response = await fetch(`/api/group/alliances?group_id=${encodeURIComponent(groupId)}`, {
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
        return;
      }

      // Get alliances where this clan is a member
      const { data: memberships, error: memberError } = await supabase
        .from('alliance_members')
        .select('id, alliance_id')
        .eq('group_id', groupId)
        .in('status', ['active', 'pending'])
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });

      if (memberError) throw memberError;

      if (!memberships || memberships.length === 0) {
        setAlliances([]);
        setLoading(false);
        return;
      }

      const allianceIds = memberships.map((membership) => membership.alliance_id);

      // Fetch full alliance data
      const { data: allianceData, error: allianceError } = await supabase
        .from('alliances')
        .select(`
          *,
          alliance_members (
            *,
            clans:clan_id (name, slug)
          )
        `)
        .in('id', allianceIds);

      if (allianceError) throw allianceError;

      const alliancesById = new Map((allianceData || []).map((alliance) => [alliance.id, alliance]));
      const transformed = allianceIds.flatMap((allianceId) => {
        const alliance = alliancesById.get(allianceId);
        if (!alliance) return [];
        return [{
          ...alliance,
          members: (alliance.alliance_members || []).map((member: Record<string, unknown>) => ({
            ...member,
            clan: member.clans,
          })),
        }];
      }) as AllianceWithMembers[];

      setAlliances(transformed);
    } catch (err) {
      console.error('Error fetching alliances:', err);
      setError(err instanceof Error ? err.message : 'Failed to load alliances');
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

  const myAlliance = alliances.find((a) =>
    a.members.some((m) => m.group_id === groupId && m.status === 'active')
  ) || null;

  const createAlliance = async (data: AllianceData): Promise<string> => {
    if (!groupId) throw new Error('No clan selected');

    if (canUseV2Api) {
      const payload = await callApi({ action: 'create_alliance', group_id: groupId, alliance: data });
      if (!payload || typeof payload !== 'object' || !('id' in payload) || typeof payload.id !== 'string') {
        throw new Error('Invalid alliance creation response');
      }
      await fetchData();
      return payload.id;
    }

    // Create alliance
    const { data: newAlliance, error: createError } = await supabase
      .from('alliances')
      .insert({
        ...data,
        leader_group_id: groupId,
      })
      .select()
      .single();

    if (createError) throw createError;

    // Add self as founding member
    const { error: memberError } = await supabase
      .from('alliance_members')
      .insert({
        alliance_id: newAlliance.id,
        group_id: groupId,
        status: 'active',
        is_founder: true,
        can_invite: true,
        can_create_events: true,
        joined_at: new Date().toISOString(),
      });

    if (memberError) throw memberError;

    await fetchData();
    return newAlliance.id;
  };

  const updateAlliance = async (id: string, data: Partial<AllianceData>) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'update_alliance', group_id: groupId, alliance_id: id, changes: data });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('alliances')
      .update({ ...data, updated_at: new Date().toISOString() })
      .eq('id', id);

    if (updateError) throw updateError;
    await fetchData();
  };

  const dissolveAlliance = async (id: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'dissolve_alliance', group_id: groupId, alliance_id: id });
      await fetchData();
      return;
    }
    // Update all members to dissolved
    await supabase
      .from('alliance_members')
      .update({ status: 'dissolved' as AllianceStatus, left_at: new Date().toISOString() })
      .eq('alliance_id', id);

    // Delete alliance
    const { error: deleteError } = await supabase
      .from('alliances')
      .delete()
      .eq('id', id);

    if (deleteError) throw deleteError;
    await fetchData();
  };

  const inviteGuild = async (allianceId: string, targetClanId: string) => {
    if (!groupId) throw new Error('No clan selected');

    if (canUseV2Api) {
      await callApi({
        action: 'invite_group', group_id: groupId,
        alliance_id: allianceId, target_group_id: targetClanId,
      });
      await fetchData();
      return;
    }
    const { error: insertError } = await supabase
      .from('alliance_members')
      .insert({
        alliance_id: allianceId,
        group_id: targetClanId,
        status: 'pending',
        invited_by: groupId,
      });

    if (insertError) throw insertError;
    await fetchData();
  };

  const respondToInvite = async (memberId: string, accept: boolean) => {
    const status: AllianceStatus = accept ? 'active' : 'dissolved';

    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'respond_to_invite', group_id: groupId, member_id: memberId, accept });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('alliance_members')
      .update({
        status,
        joined_at: accept ? new Date().toISOString() : null,
        left_at: accept ? null : new Date().toISOString(),
      })
      .eq('id', memberId);

    if (updateError) throw updateError;
    await fetchData();
  };

  const leaveAlliance = async (allianceId: string) => {
    if (!groupId) throw new Error('No clan selected');

    if (canUseV2Api) {
      await callApi({ action: 'leave_alliance', group_id: groupId, alliance_id: allianceId });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('alliance_members')
      .update({
        status: 'dissolved' as AllianceStatus,
        left_at: new Date().toISOString(),
      })
      .eq('alliance_id', allianceId)
      .eq('group_id', groupId);

    if (updateError) throw updateError;
    await fetchData();
  };

  const updateMemberPermissions = async (memberId: string, canInvite: boolean, canCreateEvents: boolean) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({
        action: 'update_member_permissions', group_id: groupId, member_id: memberId,
        can_invite: canInvite, can_create_events: canCreateEvents,
      });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('alliance_members')
      .update({ can_invite: canInvite, can_create_events: canCreateEvents })
      .eq('id', memberId);

    if (updateError) throw updateError;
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
