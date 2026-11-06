'use client';

import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { getClientAuthStack } from '@/lib/authStack';
import { Party, PartyWithRoster, PartyRoster, PartyRole, CharacterWithProfessions } from '@/lib/types';

interface UsePartiesReturn {
  parties: PartyWithRoster[];
  loading: boolean;
  error: string | null;
  // Party CRUD
  createParty: (party: Omit<Party, 'id' | 'created_at' | 'updated_at'>) => Promise<Party | null>;
  updateParty: (id: string, updates: Partial<Party>) => Promise<void>;
  deleteParty: (id: string) => Promise<void>;
  // Roster management
  assignCharacter: (partyId: string, characterId: string, role: PartyRole) => Promise<void>;
  removeFromRoster: (partyId: string, characterId: string) => Promise<void>;
  updateRosterRole: (partyId: string, characterId: string, role: PartyRole) => Promise<void>;
  toggleConfirmed: (partyId: string, characterId: string, confirmed: boolean) => Promise<void>;
  // Utils
  refresh: () => Promise<void>;
}

export function useParties(
  groupId: string | null,
  characters: CharacterWithProfessions[]
): UsePartiesReturn {
  const [parties, setParties] = useState<PartyWithRoster[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canUseV2Api = getClientAuthStack() === 'v2';

  const callApi = useCallback(async <T,>(body: Record<string, unknown>): Promise<T> => {
    const response = await fetch('/api/group/parties', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({})) as { error?: string } & T;
    if (!response.ok) throw new Error(payload.error || `Party request failed (${response.status})`);
    return payload;
  }, []);

  // Fetch parties with roster
  const fetchParties = useCallback(async () => {
    if (!groupId) return;

    try {
      if (canUseV2Api) {
        const response = await fetch(`/api/group/parties?group_id=${encodeURIComponent(groupId)}`, {
          credentials: 'include', cache: 'no-store',
        });
        const payload = await response.json().catch(() => ({})) as {
          parties?: Array<Record<string, unknown>>;
          error?: string;
        };
        if (!response.ok) throw new Error(payload.error || `Failed to load parties (${response.status})`);
        const enrichedParties = (payload.parties || []).map(party => {
          const roster = (party.party_roster as PartyRoster[] | undefined || []).map(entry => ({
            ...entry,
            character: characters.find(character => character.id === entry.character_id),
          }));
          return { ...party, roster } as PartyWithRoster;
        });
        setParties(enrichedParties);
        return;
      }

      const { data: partiesData, error: partiesError } = await supabase
        .from('parties')
        .select(`
          *,
          party_roster (*)
        `)
        .eq('group_id', groupId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true });

      if (partiesError) throw partiesError;

      // Enrich roster with character data
      const enrichedParties: PartyWithRoster[] = (partiesData || []).map(party => {
        const roster = (party.party_roster || []).map((r: PartyRoster) => {
          const character = characters.find(c => c.id === r.character_id);
          return { ...r, character };
        });
        return { ...party, roster };
      });

      setParties(enrichedParties);
    } catch (err) {
      console.error('Error fetching parties:', err);
      setError(err instanceof Error ? err.message : 'Failed to load parties');
    }
  }, [canUseV2Api, characters, groupId]);

  // Initial fetch
  useEffect(() => {
    const load = async () => {
      setLoading(true);
      await fetchParties();
      setLoading(false);
    };
    if (groupId) load();
  }, [groupId, fetchParties]);

  // Create party
  const createParty = async (
    party: Omit<Party, 'id' | 'created_at' | 'updated_at'>
  ): Promise<Party | null> => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      const { party: created } = await callApi<{ party: Party }>({
        action: 'create_party', group_id: groupId,
        party: {
          name: party.name, description: party.description, tanks_needed: party.tanks_needed,
          clerics_needed: party.clerics_needed, bards_needed: party.bards_needed,
          ranged_dps_needed: party.ranged_dps_needed, melee_dps_needed: party.melee_dps_needed,
        },
      });
      await fetchParties();
      return created;
    }
    const { data, error: createError } = await supabase
      .from('parties')
      .insert(party)
      .select()
      .single();

    if (createError) {
      setError(createError.message);
      throw createError;
    }

    await fetchParties();
    return data;
  };

  // Update party
  const updateParty = async (id: string, updates: Partial<Party>) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({
        action: 'update_party', group_id: groupId, party_id: id,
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
      return;
    }
    const { error: updateError } = await supabase
      .from('parties')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select();

    if (updateError) {
      setError(updateError.message);
      throw updateError;
    }

    await fetchParties();
  };

  // Delete party
  const deleteParty = async (id: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'delete_party', group_id: groupId, party_id: id });
      setParties(prev => prev.filter(party => party.id !== id));
      return;
    }
    const { error: deleteError } = await supabase
      .from('parties')
      .delete()
      .eq('id', id)
      .select();

    if (deleteError) {
      setError(deleteError.message);
      throw deleteError;
    }

    setParties(prev => prev.filter(p => p.id !== id));
  };

  // Assign character to party
  const assignCharacter = async (
    partyId: string,
    characterId: string,
    role: PartyRole
  ) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'assign_character', group_id: groupId, party_id: partyId, character_id: characterId, role });
      await fetchParties();
      return;
    }
    const { error: assignError } = await supabase
      .from('party_roster')
      .upsert({
        party_id: partyId,
        character_id: characterId,
        role,
        assigned_at: new Date().toISOString(),
      }, {
        onConflict: 'party_id,character_id'
      })
      .select();

    if (assignError) {
      setError(assignError.message);
      throw assignError;
    }

    await fetchParties();
  };

  // Remove from roster
  const removeFromRoster = async (partyId: string, characterId: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'remove_character', group_id: groupId, party_id: partyId, character_id: characterId });
      setParties(prev => prev.map(party => party.id === partyId
        ? { ...party, roster: party.roster.filter(entry => entry.character_id !== characterId) }
        : party));
      return;
    }
    const { error: removeError } = await supabase
      .from('party_roster')
      .delete()
      .eq('party_id', partyId)
      .eq('character_id', characterId)
      .select();

    if (removeError) {
      setError(removeError.message);
      throw removeError;
    }

    // Optimistic update
    setParties(prev => prev.map(p => {
      if (p.id !== partyId) return p;
      return {
        ...p,
        roster: p.roster.filter(r => r.character_id !== characterId)
      };
    }));
  };

  // Update roster role
  const updateRosterRole = async (
    partyId: string,
    characterId: string,
    role: PartyRole
  ) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'update_roster_role', group_id: groupId, party_id: partyId, character_id: characterId, role });
      setParties(prev => prev.map(party => party.id === partyId
        ? { ...party, roster: party.roster.map(entry => entry.character_id === characterId ? { ...entry, role } : entry) }
        : party));
      return;
    }
    const { error: updateError } = await supabase
      .from('party_roster')
      .update({ role })
      .eq('party_id', partyId)
      .eq('character_id', characterId)
      .select();

    if (updateError) {
      setError(updateError.message);
      throw updateError;
    }

    // Optimistic update
    setParties(prev => prev.map(p => {
      if (p.id !== partyId) return p;
      return {
        ...p,
        roster: p.roster.map(r => 
          r.character_id === characterId ? { ...r, role } : r
        )
      };
    }));
  };

  // Toggle confirmed status
  const toggleConfirmed = async (
    partyId: string,
    characterId: string,
    confirmed: boolean
  ) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'toggle_confirmed', group_id: groupId, party_id: partyId, character_id: characterId, confirmed });
      setParties(prev => prev.map(party => party.id === partyId
        ? { ...party, roster: party.roster.map(entry => entry.character_id === characterId
          ? { ...entry, is_confirmed: confirmed } : entry) }
        : party));
      return;
    }
    const { error: updateError } = await supabase
      .from('party_roster')
      .update({ is_confirmed: confirmed })
      .eq('party_id', partyId)
      .eq('character_id', characterId)
      .select();

    if (updateError) {
      setError(updateError.message);
      throw updateError;
    }

    // Optimistic update
    setParties(prev => prev.map(p => {
      if (p.id !== partyId) return p;
      return {
        ...p,
        roster: p.roster.map(r => 
          r.character_id === characterId ? { ...r, is_confirmed: confirmed } : r
        )
      };
    }));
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
