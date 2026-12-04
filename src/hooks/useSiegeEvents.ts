'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { 
  SiegeEvent, 
  SiegeRoster, 
  SiegeEventWithRoster,
  SiegeType, 
  SiegeRole, 
  RosterStatus 
} from '@/lib/types';

function transformSieges(value: unknown): SiegeEventWithRoster[] {
  if (!Array.isArray(value)) throw new Error('Invalid siege response');
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid siege response');
    const siege = item as Record<string, unknown>;
    const rawRoster = siege.siege_roster ?? [];
    if (!Array.isArray(rawRoster)) throw new Error('Invalid siege roster response');
    return {
      id: siege.id as string,
      group_id: (siege.group_id ?? siege.clan_id) as string,
      title: siege.title as string,
      description: siege.description as string | null,
      siege_type: siege.siege_type as SiegeType,
      target_name: siege.target_name as string,
      starts_at: siege.starts_at as string,
      declaration_ends_at: siege.declaration_ends_at as string | null,
      max_participants: siege.max_participants as number,
      frontline_needed: siege.frontline_needed as number,
      ranged_needed: siege.ranged_needed as number,
      healer_needed: siege.healer_needed as number,
      siege_operator_needed: siege.siege_operator_needed as number,
      scout_needed: siege.scout_needed as number,
      reserve_needed: siege.reserve_needed as number,
      is_cancelled: siege.is_cancelled as boolean,
      result: siege.result as SiegeEvent['result'],
      created_by: siege.created_by as string | null,
      created_at: siege.created_at as string,
      updated_at: siege.updated_at as string,
      roster: rawRoster.map((entryValue: unknown) => {
        if (!entryValue || typeof entryValue !== 'object' || Array.isArray(entryValue)) {
          throw new Error('Invalid siege roster entry');
        }
        const entry = entryValue as SiegeRoster & { members?: Record<string, unknown> | null };
        return {
          id: entry.id,
          siege_id: entry.siege_id,
          character_id: entry.character_id,
          user_id: entry.user_id,
          role: entry.role as SiegeRole,
          is_leader: entry.is_leader,
          priority: entry.priority,
          status: entry.status as RosterStatus,
          signed_up_at: entry.signed_up_at,
          confirmed_at: entry.confirmed_at,
          checked_in_at: entry.checked_in_at,
          note: entry.note,
          character: entry.members ? {
            id: entry.members.id as string,
            name: entry.members.name as string,
            race: entry.members.race,
            primary_archetype: entry.members.primary_archetype,
            secondary_archetype: entry.members.secondary_archetype,
            level: entry.members.level as number | null,
            is_main: entry.members.is_main as boolean | null,
            professions: [],
          } : undefined,
        };
      }),
    } as SiegeEventWithRoster;
  });
}

// Data for creating/updating siege events
export interface SiegeEventData {
  title: string;
  description?: string;
  siege_type: SiegeType;
  target_name: string;
  starts_at: string;
  declaration_ends_at?: string;
  max_participants?: number;
  frontline_needed?: number;
  ranged_needed?: number;
  healer_needed?: number;
  siege_operator_needed?: number;
  scout_needed?: number;
  reserve_needed?: number;
}

// Data for roster signup
export interface RosterSignupData {
  character_id: string;
  role: SiegeRole;
  note?: string;
}

interface UseSiegeEventsReturn {
  sieges: SiegeEventWithRoster[];
  upcomingSieges: SiegeEventWithRoster[];
  loading: boolean;
  error: string | null;
  // Event actions
  createSiege: (data: SiegeEventData) => Promise<SiegeEvent>;
  updateSiege: (id: string, data: Partial<SiegeEventData>) => Promise<void>;
  cancelSiege: (id: string) => Promise<void>;
  setSiegeResult: (id: string, result: 'victory' | 'defeat' | 'draw') => Promise<void>;
  // Roster actions
  signUp: (siegeId: string, data: RosterSignupData) => Promise<void>;
  withdraw: (siegeId: string, characterId: string) => Promise<void>;
  updateRosterStatus: (rosterId: string, status: RosterStatus) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useSiegeEvents(groupId: string | null): UseSiegeEventsReturn {
  const [sieges, setSieges] = useState<SiegeEventWithRoster[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async <T,>(body: Record<string, unknown>): Promise<T> => {
    const response = await apiFetch('/api/group/sieges', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from siege API'); }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Siege request failed (${response.status})`;
      throw new Error(message);
    }
    if (!payload || typeof payload !== 'object') throw new Error('Invalid response from siege API');
    return payload as T;
  }, []);

  // Fetch all siege events with rosters
  const fetchData = useCallback(async () => {
    if (!groupId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await apiFetch(`/api/group/sieges?group_id=${encodeURIComponent(groupId)}`, {
        credentials: 'include', cache: 'no-store',
      });
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from siege API'); }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Failed to load sieges (${response.status})`;
        throw new Error(message);
      }
      if (!payload || typeof payload !== 'object' || !('sieges' in payload)) {
        throw new Error('Invalid siege response');
      }
      setSieges(transformSieges(payload.sieges));
    } catch (err) {
      console.error('Error fetching siege events:', err);
      setError(err instanceof Error ? err.message : 'Failed to load sieges');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  // Initial fetch
  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  // Create siege event
  const createSiege = async (data: SiegeEventData): Promise<SiegeEvent> => {
    if (!groupId) throw new Error('No clan selected');

    const siege = await callApi<SiegeEvent>({
      action: 'create_siege', group_id: groupId, siege: { ...data },
    });
    await fetchData();
    return siege;
  };

  // Update siege event
  const updateSiege = async (id: string, data: Partial<SiegeEventData>) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_siege', group_id: groupId, siege_id: id, changes: data });
    await fetchData();
  };

  // Cancel siege
  const cancelSiege = async (id: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'cancel_siege', group_id: groupId, siege_id: id });
    await fetchData();
  };

  // Set siege result
  const setSiegeResult = async (id: string, result: 'victory' | 'defeat' | 'draw') => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'set_siege_result', group_id: groupId, siege_id: id, result });
    await fetchData();
  };

  // Sign up for siege
  const signUp = async (siegeId: string, data: RosterSignupData) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({
      action: 'sign_up', group_id: groupId, siege_id: siegeId,
      character_id: data.character_id, role: data.role, note: data.note,
    });
    await fetchData();
  };

  // Withdraw from siege
  const withdraw = async (siegeId: string, characterId: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'withdraw', group_id: groupId, siege_id: siegeId, character_id: characterId });
    await fetchData();
  };

  // Update roster status
  const updateRosterStatus = async (rosterId: string, status: RosterStatus) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_roster_status', group_id: groupId, roster_id: rosterId, status });
    await fetchData();
  };

  // Filter upcoming sieges
  const upcomingSieges = sieges.filter((s) => {
    const startsAt = new Date(s.starts_at);
    return startsAt > new Date() && !s.is_cancelled;
  });

  return {
    sieges,
    upcomingSieges,
    loading,
    error,
    createSiege,
    updateSiege,
    cancelSiege,
    setSiegeResult,
    signUp,
    withdraw,
    updateRosterStatus,
    refresh: fetchData,
  };
}
