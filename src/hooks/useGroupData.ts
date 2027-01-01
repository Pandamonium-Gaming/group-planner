'use client';

import { useState, useEffect, useCallback } from 'react';
import { Clan, CharacterWithProfessions, MemberProfession, RankLevel, Race, Archetype } from '@/lib/types';
import { resetChangedWowProfessionRanks } from '@/games/wowforever/config';
import { isValidWowSkills } from '@/games/wowforever/config/skills';
import { handleAsyncError } from '@/lib/errorHandling';
import { apiFetch } from '@/lib/apiFetch';

// Character data for creating/updating
export interface CharacterData {
  name: string;
  race?: Race | null;
  primary_archetype?: Archetype | null;
  secondary_archetype?: Archetype | null;
  level?: number;
  is_main?: boolean;
  user_id?: string | null; // Allow setting user_id for ownership
  preferred_role?: string[] | null;
  rank?: string | null;
  ror_faction?: string | null;
  ror_class?: string | null;
  wow_race?: string | null;
  wow_faction?: 'Alliance' | 'Horde' | null;
  wow_class?: string | null;
  wow_main_spec?: string | null;
  wow_secondary_spec?: string | null;
  wow_profession_1?: string | null;
  wow_profession_2?: string | null;
  wow_profession_1_rank?: CharacterWithProfessions['wow_profession_1_rank'];
  wow_profession_2_rank?: CharacterWithProfessions['wow_profession_2_rank'];
  wow_skills?: CharacterWithProfessions['wow_skills'];
  subscriber_tier?: 'centurion' | 'imperator' | null;
  subscriber_since?: string | null;
  subscriber_ships_month?: string | null;
}

interface UseGroupDataReturn {
  group: Clan | null;
  characters: CharacterWithProfessions[];
  loading: boolean;
  error: string | null;
  // Actions
  addCharacter: (data: CharacterData) => Promise<void>;
  updateCharacter: (id: string, data: Partial<CharacterData>) => Promise<void>;
  deleteCharacter: (id: string) => Promise<void>;
  setProfessionRank: (characterId: string, professionId: string, rank: RankLevel | null, level?: number, quality?: number) => Promise<void>;
  refresh: () => Promise<void>;
  // Legacy aliases
  members: CharacterWithProfessions[];
  addMember: (name: string) => Promise<void>;
  updateMember: (id: string, name: string) => Promise<void>;
  deleteMember: (id: string) => Promise<void>;
}

export function useGroupData(groupSlug: string, gameSlug?: string): UseGroupDataReturn {
  const [group, setGroup] = useState<Clan | null>(null);
  const [characters, setCharacters] = useState<CharacterWithProfessions[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const callMembersApi = useCallback(
    async <T>(body: Record<string, unknown>, defaultError: string): Promise<T> => {
      const response = await apiFetch('/api/group/members', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string; details?: string };
        throw new Error(payload.details || payload.error || `${defaultError} (${response.status})`);
      }

      return (await response.json()) as T;
    },
    []
  );

  const resolveCurrentUserId = useCallback(async (): Promise<string | null> => {
    try {
      const response = await apiFetch('/api/auth/session', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Failed to load session (${response.status})`);
      const payload = await response.json() as { authenticated?: boolean; user?: { id?: string | null } };
      return payload.authenticated ? payload.user?.id ?? null : null;
    } catch (err) {
      console.error('[useGroupData] Failed to resolve current user:', err);
      throw err;
    }
  }, []);

  // Reset state when groupSlug or gameSlug changes (prevent stale data on route transition)
  useEffect(() => {
    const timerId = setTimeout(() => {
      setGroup(null);
      setCharacters([]);
      setLoading(true);
    }, 0);

    return () => clearTimeout(timerId);
  }, [groupSlug, gameSlug]);

  // Fetch clan (no longer auto-creates - that's handled by UI)
  const fetchClan = useCallback(async (): Promise<Clan | null> => {
    try {
      const response = await apiFetch(`/api/groups/by-slug?slug=${encodeURIComponent(groupSlug)}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string; details?: string };
        throw new Error(payload.details || payload.error || `Failed to load group (${response.status})`);
      }
      const payload = await response.json() as { group?: Clan | null };
      return payload.group || null;
    } catch (err) {
      setError(handleAsyncError(err, 'Failed to load clan', { context: 'fetchClan', groupSlug }));
      return null;
    }
  }, [groupSlug]);

  // Fetch all data
  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const groupData = await fetchClan();
      if (!groupData) {
        setLoading(false);
        return;
      }

      setGroup(groupData);

      let charactersData: CharacterWithProfessions[] = [];
      const response = await apiFetch(
        `/api/group/members?group_id=${encodeURIComponent(groupData.id)}&game_slug=${encodeURIComponent(gameSlug || 'aoc')}`,
        { method: 'GET', credentials: 'include', cache: 'no-store' }
      );
      if (response.ok) {
        const payload = await response.json() as { members?: CharacterWithProfessions[] };
        charactersData = payload.members || [];
      } else if (response.status === 403) {
        const ownResponse = await apiFetch(`/api/group/members?group_id=${encodeURIComponent(groupData.id)}&view=self`, {
          credentials: 'include', cache: 'no-store',
        });
        if (!ownResponse.ok) throw new Error(`Failed to load your membership (${ownResponse.status})`);
        const own = await ownResponse.json() as { membership: { role: string } | null };
        if (own.membership && own.membership.role !== 'pending') throw new Error('Failed to load members (403)');
      } else {
        throw new Error(`Failed to load members (${response.status})`);
      }

      const charactersWithProfessions: CharacterWithProfessions[] = (charactersData || []).map((char) => ({
        ...char,
        professions:
          ('professions' in char
            ? char.professions
            : (char as { member_professions?: MemberProfession[] }).member_professions) || [],
        // Ensure defaults for new fields
        race: char.race || null,
        primary_archetype: char.primary_archetype || null,
        secondary_archetype: char.secondary_archetype || null,
        level: char.level || 1,
        is_main: char.is_main || false,
      }));

      setCharacters(charactersWithProfessions);
    } catch (err) {
      setError(handleAsyncError(err, 'Failed to load data', { context: 'fetchData', groupSlug }));
    } finally {
      setLoading(false);
    }
  }, [fetchClan, gameSlug]);

  // Initial fetch
  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  // Add character with full data
  const addCharacter = async (data: CharacterData) => {
    if (!group) throw new Error('Group not found');

    const currentUserId = await resolveCurrentUserId();
    const targetGameSlug = gameSlug || 'aoc';
    if (targetGameSlug === 'wowforever' && Object.hasOwn(data, 'wow_skills') && !isValidWowSkills(data.wow_skills)) {
      throw new Error('Invalid WoW skill data');
    }
    const targetUserId = data.user_id !== undefined ? data.user_id : (currentUserId || null);
    const payload = await callMembersApi<{ character?: { id?: string }; subscriberSyncHandled?: boolean }>(
      {
        action: 'create_character',
        group_id: group.id,
        game_slug: targetGameSlug,
        character: {
          ...buildMemberUpdate(data as Partial<CharacterData> & Record<string, unknown>, targetGameSlug),
          user_id: targetUserId,
          name: data.name,
          level: data.level || 1,
          is_main: data.is_main || false,
        },
      },
      'Failed to create character'
    );
    if (!payload.character?.id) throw new Error('Character API did not return the saved character');

    // Handle subscriber tier for Star Citizen new character creation
    if (!payload.subscriberSyncHandled && targetGameSlug === 'starcitizen' && data.subscriber_tier) {
      await callMembersApi(
        {
          action: 'sync_subscriber_tier',
          group_id: group.id,
          character_id: payload.character.id,
          old_tier: null,
          new_tier: data.subscriber_tier,
        },
        'sync subscriber ships'
      );
    }

    await fetchData();
  };

  const buildMemberUpdate = (
    data: Partial<CharacterData> & Record<string, unknown>,
    effectiveGame: string
  ) => {
    const payload: Record<string, unknown> = {};

    if ('name' in data) payload.name = data.name;
    if ('level' in data) payload.level = data.level;
    if ('is_main' in data) payload.is_main = data.is_main;
    if ('user_id' in data) payload.user_id = data.user_id;
    if ('preferred_role' in data) payload.preferred_role = data.preferred_role;
    if ('rank' in data) payload.rank = data.rank;

    if (effectiveGame === 'aoc') {
      if ('race' in data) payload.race = data.race ?? null;
      if ('primary_archetype' in data) payload.primary_archetype = data.primary_archetype ?? null;
      if ('secondary_archetype' in data) payload.secondary_archetype = data.secondary_archetype ?? null;
    }

    if (effectiveGame === 'ror') {
      if ('ror_faction' in data) payload.ror_faction = data.ror_faction ?? null;
      if ('ror_class' in data) payload.ror_class = data.ror_class ?? null;
    }

    if (effectiveGame === 'wowforever') {
      [
        'wow_race',
        'wow_faction',
        'wow_class',
        'wow_main_spec',
        'wow_secondary_spec',
        'wow_profession_1',
        'wow_profession_2',
        'wow_profession_1_rank',
        'wow_profession_2_rank',
        'wow_skills',
      ].forEach((field) => {
        if (field in data) payload[field] = data[field] ?? null;
      });
    }

    if (effectiveGame === 'starcitizen') {
      if ('subscriber_tier' in data) payload.subscriber_tier = data.subscriber_tier ?? null;
      if ('subscriber_since' in data) payload.subscriber_since = data.subscriber_since ?? null;
      if ('subscriber_ships_month' in data) payload.subscriber_ships_month = data.subscriber_ships_month ?? null;
    }

    return payload;
  };

  // Update character
  const updateCharacter = async (id: string, data: Partial<CharacterData>) => {
    const currentUserId = await resolveCurrentUserId();

    if (!currentUserId) {
      throw new Error('You must be logged in to update a character');
    }

    // Get the character being updated
    const character = characters.find(c => c.id === id);
    if (!character) {
      throw new Error('Character not found');
    }

    // Get current user's role in the group
    if (!group) {
      throw new Error('Group not found');
    }

    const effectiveGame = character.game_slug || gameSlug ||
      ('game_slug' in data && typeof data.game_slug === 'string' ? data.game_slug : '') || 'aoc';
    if (effectiveGame === 'wowforever' && Object.hasOwn(data, 'wow_skills') && !isValidWowSkills(data.wow_skills)) {
      throw new Error('Invalid WoW skill data');
    }
    // Claim ownership if character doesn't have a user_id
    // This allows users to take ownership of existing characters by editing them
    const updateData = { ...data } as Partial<CharacterData> & Record<string, unknown>;
    if (currentUserId) {
      const character = characters.find(c => c.id === id);
      if (character && !character.user_id) {
        updateData.user_id = currentUserId;
      }
    }

    const memberData = buildMemberUpdate(effectiveGame === 'wowforever'
      ? resetChangedWowProfessionRanks(updateData, character) : updateData, effectiveGame);

    if (Object.keys(memberData).length === 0) {
      await fetchData();
      return;
    }

    const updatePayload = await callMembersApi<{ success: boolean; subscriberSyncHandled?: boolean }>(
      {
        action: 'update_character',
        group_id: group.id,
        character_id: id,
        changes: memberData,
      },
      'Failed to update character'
    );
    if (!updatePayload.success) throw new Error('Character API did not confirm the update');

    if (!updatePayload.subscriberSyncHandled && effectiveGame === 'starcitizen'
      && Object.prototype.hasOwnProperty.call(data, 'subscriber_tier')) {
      const oldTier = character.subscriber_tier ?? null;
      const newTier = data.subscriber_tier ?? null;
      if (newTier !== oldTier) {
        await callMembersApi(
          {
            action: 'sync_subscriber_tier',
            group_id: group.id,
            character_id: id,
            old_tier: oldTier,
            new_tier: newTier,
          },
          'sync subscriber ships'
        );
      }
    }

    await fetchData();
  };

  // Delete character
  const deleteCharacter = async (id: string) => {
    const currentUserId = await resolveCurrentUserId();

    if (!currentUserId) {
      throw new Error('You must be logged in to delete a character');
    }

    // Get the character being deleted
    const character = characters.find(c => c.id === id);
    if (!character) {
      throw new Error('Character not found');
    }

    // Get current user's role in the group
    if (!group) {
      throw new Error('Group not found');
    }

    await callMembersApi(
      { action: 'delete_character', group_id: group.id, character_id: id },
      'Failed to delete character'
    );

    await fetchData();
  };

  // Set profession rank (null to remove) - uses optimistic updates
  const setProfessionRank = async (
    characterId: string,
    professionId: string,
    rank: RankLevel | null,
    level: number = 1,
    quality: number = 0
  ) => {
    if (!group) throw new Error('Group not found');
    // Optimistic update - update local state immediately
    setCharacters((prevCharacters) =>
      prevCharacters.map((character) => {
        if (character.id !== characterId) return character;

        let updatedProfessions = [...character.professions];

        if (rank === null) {
          // Remove profession
          updatedProfessions = updatedProfessions.filter(
            (p) => p.profession !== professionId
          );
        } else {
          // Add or update profession
          const existingIndex = updatedProfessions.findIndex(
            (p) => p.profession === professionId
          );
          if (existingIndex >= 0) {
            updatedProfessions[existingIndex] = {
              ...updatedProfessions[existingIndex],
              rank,
              artisan_level: level,
              quality_score: quality,
            };
          } else {
            updatedProfessions.push({
              id: `temp-${Date.now()}`, // Temporary ID
              member_id: characterId,
              profession: professionId,
              rank,
              artisan_level: level,
              quality_score: quality,
            });
          }
        }

        return { ...character, professions: updatedProfessions };
      })
    );

    // Persist to database in background
    try {
      await callMembersApi(
        {
          action: 'set_profession_rank',
          group_id: group.id,
          character_id: characterId,
          profession_id: professionId,
          rank,
          level,
          quality,
        },
        'Failed to update profession rank'
      );
    } catch (err) {
      console.error('Error setting profession rank:', err);
      setError(err instanceof Error ? err.message : 'Failed to update profession');
      // Revert on error by refetching
      await fetchData();
      throw err;
    }
  };

  // Legacy aliases for backward compatibility
  const addMember = async (name: string) => addCharacter({ name });
  const updateMember = async (id: string, name: string) => updateCharacter(id, { name });
  const deleteMember = deleteCharacter;

  return {
    group,
    characters,
    loading,
    error,
    addCharacter,
    updateCharacter,
    deleteCharacter,
    setProfessionRank,
    refresh: fetchData,
    // Legacy aliases
    members: characters,
    addMember,
    updateMember,
    deleteMember,
  };
}
