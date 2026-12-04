'use client';

import { useState, useEffect, useCallback } from 'react';
import { UserRole } from '@/lib/auth';
import { GroupRole } from '@/lib/permissions';
import { apiFetch } from '@/lib/apiFetch';

interface ClanMember {
  id: string;
  user_id: string;
  role: UserRole;
  guild_rank: string | null;
  is_creator: boolean;
  applied_at: string;
  approved_at: string | null;
  user: {
    display_name: string | null;
    discord_username: string | null;
    discord_avatar: string | null;
  } | null;
}

interface UseClanMembershipReturn {
  membership: {
    role: UserRole;
    isCreator: boolean;
    isApproved: boolean;
  } | null;
  members: ClanMember[];
  pendingMembers: ClanMember[];
  loading: boolean;
  error: string | null;
  apply: () => Promise<void>;
  acceptMember: (membershipId: string) => Promise<void>;
  rejectMember: (membershipId: string) => Promise<void>;
  updateRole: (membershipId: string, role: GroupRole) => Promise<void>;
  updateRank: (membershipId: string, rank: string | null) => Promise<void>;
  removeMember: (membershipId: string) => Promise<void>;
  refresh: () => Promise<void>;
  // Permission helpers
  canView: boolean;
  canEdit: boolean;
  canManageMembers: boolean;
  canManageRoles: boolean;
}

export function useGroupMembership(groupId: string | null, userId: string | null, gameSlug: string = 'aoc'): UseClanMembershipReturn {
  const [membership, setMembership] = useState<UseClanMembershipReturn['membership']>(null);
  const [members, setMembers] = useState<ClanMember[]>([]);
  const [pendingMembers, setPendingMembers] = useState<ClanMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Reset state when groupId or userId changes (prevent stale data on route transition)
  useEffect(() => {
    const timerId = setTimeout(() => {
      setMembership(null);
      setMembers([]);
      setPendingMembers([]);
      setLoading(true);
    }, 0);

    return () => clearTimeout(timerId);
  }, [groupId, userId]);

  const transformMembers = useCallback((rows: Array<Record<string, unknown>>) => {
    return rows.map((row) => ({
      id: String(row.id),
      user_id: String(row.user_id),
      role: row.role as UserRole,
      guild_rank: typeof row.guild_rank === 'string' ? row.guild_rank : null,
      is_creator: Boolean(row.is_creator),
      applied_at: String(row.applied_at || ''),
      approved_at: typeof row.approved_at === 'string' ? row.approved_at : null,
      user: (() => {
        const users = row.users as Array<Record<string, unknown>> | Record<string, unknown> | null | undefined;
        const user = Array.isArray(users) ? users[0] : users;
        if (!user) return null;

        return {
          display_name: typeof user.display_name === 'string' ? user.display_name : null,
          discord_username: typeof user.discord_username === 'string' ? user.discord_username : null,
          discord_avatar: typeof user.discord_avatar === 'string' ? user.discord_avatar : null,
        };
      })(),
    })) as ClanMember[];
  }, []);

  const fetchMembersViaApi = useCallback(async (includePending: boolean) => {
    if (!groupId || !userId) {
      return null;
    }

    const response = await apiFetch(
      `/api/group/members?group_id=${encodeURIComponent(groupId)}&game_slug=${encodeURIComponent(gameSlug)}&view=memberships&include_pending=${includePending ? 'true' : 'false'}`,
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      }
    );

    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string; details?: string };
      throw new Error(payload.details || payload.error || `Failed to fetch members (${response.status})`);
    }

    const payload = (await response.json()) as { members?: Array<Record<string, unknown>> };
    return transformMembers(payload.members || []);
  }, [gameSlug, groupId, transformMembers, userId]);

  const callMembershipApi = async <T,>(body: Record<string, unknown>, actionName: string): Promise<T> => {
    const response = await apiFetch('/api/group/members', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json() as T & { error?: string; details?: string };
    if (!response.ok) {
      throw new Error(payload.details || payload.error || `Failed to ${actionName} (${response.status})`);
    }
    return payload;
  };

  const applyMemberLists = useCallback((allMembers: ClanMember[]) => {
    const approved = allMembers.filter((member) => member.role !== 'pending');
    const pending = allMembers.filter((member) => member.role === 'pending');

    setMembers(approved);
    setPendingMembers(pending);

    if (!userId) {
      setMembership(null);
      return;
    }

    const current = allMembers.find((member) => member.user_id === userId) || null;
    setMembership(current ? {
      role: current.role,
      isCreator: current.is_creator,
      isApproved: current.role !== 'pending',
    } : null);
  }, [userId]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (!groupId || !userId) {
        setMembership(null);
        setMembers([]);
        setPendingMembers([]);
        return;
      }

      const response = await apiFetch(`/api/group/members?group_id=${encodeURIComponent(groupId)}&view=self`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Failed to load your membership (${response.status})`);
      const payload = await response.json() as {
        membership: { role: UserRole; is_creator: boolean; approved_at: string | null } | null
      };
      const own = payload.membership;
      setMembership(own ? { role: own.role, isCreator: own.is_creator, isApproved: own.role !== 'pending' } : null);
      if (!own || own.role === 'pending') {
        setMembers([]);
        setPendingMembers([]);
        return;
      }
      const apiMembers = await fetchMembersViaApi(own.role === 'admin' || own.role === 'officer');
      if (!apiMembers) {
        setMembers([]);
        setPendingMembers([]);
        return;
      }
      applyMemberLists(apiMembers);
    } catch (e) {
      console.error('Error refreshing clan membership:', e);
      setError(e instanceof Error ? e.message : 'Failed to refresh membership');
    } finally {
      setLoading(false);
    }
  }, [applyMemberLists, fetchMembersViaApi, groupId, userId]);

  useEffect(() => {
    const timerId = setTimeout(() => {
      void refresh();
    }, 0);

    return () => clearTimeout(timerId);
  }, [refresh]);

  const apply = async () => {
    if (!groupId || !userId) throw new Error('Not authenticated');
    await callMembershipApi({ action: 'apply', group_id: groupId }, 'apply');
    await refresh();
  };

  const acceptMember = async (membershipId: string) => {
    if (!userId) throw new Error('Not authenticated');
    if (!groupId) throw new Error('Group not found');
    await callMembershipApi({
      action: 'accept_member', group_id: groupId, membership_id: membershipId, game_slug: gameSlug,
    }, 'accept member');
    await refresh();
  };

  const rejectMember = async (membershipId: string) => {
    if (!groupId) throw new Error('Group not found');
    await callMembershipApi({ action: 'reject_member', group_id: groupId, membership_id: membershipId }, 'reject member');
    await refresh();
  };

  const updateRole = async (membershipId: string, role: GroupRole) => {
    if (!groupId) throw new Error('Group not found');
    await callMembershipApi({
      action: 'update_role', group_id: groupId, membership_id: membershipId, role,
    }, 'update role');
    await refresh();
  };

  const updateRank = async (membershipId: string, rank: string | null) => {
    if (!groupId) {
      throw new Error('Group not found');
    }

    await callMembershipApi({
      action: 'update_rank', group_id: groupId, membership_id: membershipId, rank,
    }, 'update rank');
    await refresh();
  };

  const removeMember = async (membershipId: string) => {
    if (!groupId) throw new Error('Group not found');
    await callMembershipApi({ action: 'remove_member', group_id: groupId, membership_id: membershipId }, 'remove member');
    await refresh();
  };

  // Permission helpers
  const canView = membership?.role !== 'pending' && membership?.role !== null;
  const canEdit = membership?.role === 'admin' || membership?.role === 'officer';
  const canManageMembers = membership?.role === 'admin' || membership?.role === 'officer';
  const canManageRoles = membership?.role === 'admin';

  return {
    membership,
    members,
    pendingMembers,
    loading,
    error,
    apply,
    acceptMember,
    rejectMember,
    updateRole,
    updateRank,
    removeMember,
    refresh,
    canView,
    canEdit,
    canManageMembers,
    canManageRoles,
  };
}
