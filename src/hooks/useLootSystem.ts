'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import {
  LootSystem,
  LootSystemType,
  DKPPointsWithCharacter,
  LootHistoryWithDetails,
  ItemRarity,
} from '@/lib/types';

export interface LootSystemData {
  name: string;
  system_type: LootSystemType;
  description?: string;
  starting_points?: number;
  decay_enabled?: boolean;
  decay_rate?: number;
  decay_minimum?: number;
  raid_attendance_points?: number;
  siege_attendance_points?: number;
  boss_kill_points?: number;
}

export interface LootRecordData {
  item_name: string;
  item_rarity: ItemRarity;
  item_slot?: string;
  item_description?: string;
  source_type?: string;
  source_name?: string;
  siege_id?: string;
  awarded_to?: string;
  dkp_cost?: number;
  notes?: string;
}

export interface DKPAdjustmentData {
  character_id: string;
  amount: number;
  reason: string;
}

interface UseLootSystemReturn {
  lootSystem: LootSystem | null;
  leaderboard: DKPPointsWithCharacter[];
  lootHistory: LootHistoryWithDetails[];
  loading: boolean;
  error: string | null;
  createSystem: (data: LootSystemData) => Promise<LootSystem>;
  updateSystem: (data: Partial<LootSystemData>) => Promise<void>;
  awardPoints: (data: DKPAdjustmentData) => Promise<void>;
  deductPoints: (data: DKPAdjustmentData) => Promise<void>;
  awardBulkPoints: (characterIds: string[], amount: number, reason: string) => Promise<void>;
  recordLoot: (data: LootRecordData) => Promise<void>;
  distributeLoot: (lootId: string, characterId: string, dkpCost: number) => Promise<void>;
  refresh: () => Promise<void>;
}

interface LootResponse {
  lootSystem: LootSystem | null;
  leaderboard: DKPPointsWithCharacter[];
  lootHistory: LootHistoryWithDetails[];
}

function isLootResponse(value: unknown): value is LootResponse {
  return Boolean(value && typeof value === 'object'
    && 'lootSystem' in value
    && 'leaderboard' in value && Array.isArray(value.leaderboard)
    && 'lootHistory' in value && Array.isArray(value.lootHistory));
}

export function useLootSystem(groupId: string | null): UseLootSystemReturn {
  const [lootSystem, setLootSystem] = useState<LootSystem | null>(null);
  const [leaderboard, setLeaderboard] = useState<DKPPointsWithCharacter[]>([]);
  const [lootHistory, setLootHistory] = useState<LootHistoryWithDetails[]>([]);
  const [loading, setLoading] = useState(() => groupId !== null);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async (body: Record<string, unknown>): Promise<unknown> => {
    setError(null);
    try {
      const response = await apiFetch('/api/group/loot', {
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
        throw new Error('Invalid JSON response from loot API');
      }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Loot request failed (${response.status})`;
        throw new Error(message);
      }
      return payload;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Loot request failed');
      throw err;
    }
  }, []);

  const fetchData = useCallback(async () => {
    if (!groupId) {
      setLootSystem(null);
      setLeaderboard([]);
      setLootHistory([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch(`/api/group/loot?group_id=${encodeURIComponent(groupId)}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error('Invalid JSON response from loot API');
      }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Failed to load loot data (${response.status})`;
        throw new Error(message);
      }
      if (!isLootResponse(payload)) throw new Error('Invalid loot response');
      setLootSystem(payload.lootSystem);
      setLeaderboard(payload.leaderboard);
      setLootHistory(payload.lootHistory);
    } catch (err) {
      console.error('Error fetching loot system:', err);
      setLootSystem(null);
      setLeaderboard([]);
      setLootHistory([]);
      setError(err instanceof Error ? err.message : 'Failed to load loot system');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    const timerId = setTimeout(() => { void fetchData(); }, 0);
    return () => clearTimeout(timerId);
  }, [fetchData]);

  const createSystem = async (data: LootSystemData): Promise<LootSystem> => {
    if (!groupId) throw new Error('No clan selected');
    const payload = await callApi({ action: 'create_system', group_id: groupId, system: data });
    if (!payload || typeof payload !== 'object' || !('lootSystem' in payload) || !payload.lootSystem) {
      throw new Error('Invalid loot response');
    }
    await fetchData();
    return payload.lootSystem as LootSystem;
  };

  const updateSystem = async (data: Partial<LootSystemData>) => {
    if (!lootSystem) throw new Error('No loot system configured');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_system', group_id: groupId, changes: data });
    await fetchData();
  };

  const awardPoints = async (data: DKPAdjustmentData) => {
    if (!lootSystem) throw new Error('No loot system configured');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'award_points', group_id: groupId, adjustment: data });
    await fetchData();
  };

  const deductPoints = async (data: DKPAdjustmentData) => {
    if (!lootSystem) throw new Error('No loot system configured');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'deduct_points', group_id: groupId, adjustment: data });
    await fetchData();
  };

  const awardBulkPoints = async (characterIds: string[], amount: number, reason: string) => {
    if (!lootSystem) throw new Error('No loot system configured');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'award_bulk_points', group_id: groupId, character_ids: characterIds, amount, reason });
    await fetchData();
  };

  const recordLoot = async (data: LootRecordData) => {
    if (!lootSystem) throw new Error('No loot system configured');
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'record_loot', group_id: groupId, loot: data });
    await fetchData();
  };

  const distributeLoot = async (lootId: string, characterId: string, dkpCost: number) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({
      action: 'distribute_loot', group_id: groupId, loot_id: lootId,
      character_id: characterId, dkp_cost: dkpCost,
    });
    await fetchData();
  };

  return {
    lootSystem,
    leaderboard,
    lootHistory,
    loading,
    error,
    createSystem,
    updateSystem,
    awardPoints,
    deductPoints,
    awardBulkPoints,
    recordLoot,
    distributeLoot,
    refresh: fetchData,
  };
}
