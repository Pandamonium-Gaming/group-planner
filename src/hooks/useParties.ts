'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { Party, PartyWithRoster, PartyRoster, PartyRole, CharacterWithProfessions } from '@/lib/types';

interface UsePartiesReturn {
  parties: PartyWithRoster[];
  loading: boolean;
  error: string | null;
  createParty: (party: Omit<Party, 'id' | 'created_at' | 'updated_at'>) => Promise<Party | null>;
  updateParty: (id: string, updates: Partial<Party>) => Promise<void>;
  deleteParty: (id: string) => Promise<void>;
  assignCharacter: (partyId: string, characterId: string, role: PartyRole) => Promise<void>;
  removeFromRoster: (partyId: string, characterId: string) => Promise<void>;
  updateRosterRole: (partyId: string, characterId: string, role: PartyRole) => Promise<void>;
  toggleConfirmed: (partyId: string, characterId: string, confirmed: boolean) => Promise<void>;
  refresh: () => Promise<void>;
}

interface PartiesResponse {
  parties: Array<Record<string, unknown> & { party_roster?: PartyRoster[] }>;
}

export function useParties(
  groupId: string | null,
  characters: CharacterWithProfessions[],
): UsePartiesReturn {
  const [parties, setParties] = useState<PartyWithRoster[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async <T,>(body: Record<string, unknown>): Promise<T> => {
    try {
      const response = await apiFetch('/api/group/parties', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error('Invalid JSON response from party API');
      }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Party request failed (${response.status})`;
        throw new Error(message);
      }
      setError(null);
      return payload as T;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Party request failed');
      throw err;
    }
  }, []);

  const fetchParties = useCallback(async () => {
    if (!groupId) return;
    setError(null);
    try {
      const response = await apiFetch(`/api/group/parties?group_id=${encodeURIComponent(groupId)}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error('Invalid JSON response from party API');
      }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Failed to load parties (${response.status})`;
        throw new Error(message);
      }
      if (!payload || typeof payload !== 'object' || !('parties' in payload) || !Array.isArray(payload.parties)) {
        throw new Error('Invalid party response');
      }
      const enriched = (payload as PartiesResponse).parties.map(party => {
        const roster = (party.party_roster || []).map(entry => ({
          ...entry,
          character: characters.find(character => character.id === entry.character_id),
        }));
        return { ...party, roster } as PartyWithRoster;
      });
      setParties(enriched);
    } catch (err) {
      console.error('Error fetching parties:', err);
      setParties([]);
      setError(err instanceof Error ? err.message : 'Failed to load parties');
    }
  }, [characters, groupId]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      await fetchParties();
      if (active) setLoading(false);
    };
    if (groupId) void load();
    return () => { active = false; };
  }, [fetchParties, groupId]);

  const createParty = async (
    party: Omit<Party, 'id' | 'created_at' | 'updated_at'>,
  ): Promise<Party | null> => {
    if (!groupId) throw new Error('No clan selected');
    const { party: created } = await callApi<{ party: Party }>({
      action: 'create_party',
      group_id: groupId,
      party: {
        name: party.name,
        description: party.description,
        tanks_needed: party.tanks_needed,
        clerics_needed: party.clerics_needed,
        bards_needed: party.bards_needed,
        ranged_dps_needed: party.ranged_dps_needed,
        melee_dps_needed: party.melee_dps_needed,
      },
    });
    await fetchParties();
    return created;
  };

  const updateParty = async (id: string, updates: Partial<Party>) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({
      action: 'update_party',
      group_id: groupId,
      party_id: id,
      changes: {
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.description !== undefined ? { description: updates.description } : {}),
        ...(updates.tanks_needed !== undefined ? { tanks_needed: updates.tanks_needed } : {}),
        ...(updates.clerics_needed !== undefined ? { clerics_needed: updates.clerics_needed } : {}),
        ...(updates.bards_needed !== undefined ? { bards_needed: updates.bards_needed } : {}),
        ...(updates.ranged_dps_needed !== undefined ? { ranged_dps_needed: updates.ranged_dps_needed } : {}),
        ...(updates.melee_dps_needed !== undefined ? { melee_dps_needed: updates.melee_dps_needed } : {}),
      },
    });
    await fetchParties();
  };

  const deleteParty = async (id: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'delete_party', group_id: groupId, party_id: id });
    setParties(previous => previous.filter(party => party.id !== id));
  };

  const assignCharacter = async (partyId: string, characterId: string, role: PartyRole) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'assign_character', group_id: groupId, party_id: partyId, character_id: characterId, role });
    await fetchParties();
  };

  const removeFromRoster = async (partyId: string, characterId: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'remove_character', group_id: groupId, party_id: partyId, character_id: characterId });
    setParties(previous => previous.map(party => party.id === partyId
      ? { ...party, roster: party.roster.filter(entry => entry.character_id !== characterId) }
      : party));
  };

  const updateRosterRole = async (partyId: string, characterId: string, role: PartyRole) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_roster_role', group_id: groupId, party_id: partyId, character_id: characterId, role });
    setParties(previous => previous.map(party => party.id === partyId
      ? { ...party, roster: party.roster.map(entry => entry.character_id === characterId ? { ...entry, role } : entry) }
      : party));
  };

  const toggleConfirmed = async (partyId: string, characterId: string, confirmed: boolean) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'toggle_confirmed', group_id: groupId, party_id: partyId, character_id: characterId, confirmed });
    setParties(previous => previous.map(party => party.id === partyId
      ? { ...party, roster: party.roster.map(entry => entry.character_id === characterId
        ? { ...entry, is_confirmed: confirmed } : entry) }
      : party));
  };

  return {
    parties,
    loading,
    error,
    createParty,
    updateParty,
    deleteParty,
    assignCharacter,
    removeFromRoster,
    updateRosterRole,
    toggleConfirmed,
    refresh: fetchParties,
  };
}
