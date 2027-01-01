'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import {
  FreeholdWithBuildings,
  FreeholdBuilding,
  FreeholdSize,
  FreeholdBuildingType,
} from '@/lib/types';

export interface FreeholdData {
  name: string;
  node_name?: string;
  region?: string;
  coordinates?: string;
  size: FreeholdSize;
  is_public?: boolean;
  description?: string;
}

export interface BuildingData {
  building_type: FreeholdBuildingType;
  building_name?: string;
  tier?: number;
  profession_id?: string;
  is_guild_accessible?: boolean;
  usage_fee?: number;
}

interface UseFreeholdsReturn {
  freeholds: FreeholdWithBuildings[];
  myFreehold: FreeholdWithBuildings | null;
  loading: boolean;
  error: string | null;
  createFreehold: (data: FreeholdData) => Promise<void>;
  updateFreehold: (id: string, data: Partial<FreeholdData>) => Promise<void>;
  deleteFreehold: (id: string) => Promise<void>;
  addBuilding: (freeholdId: string, data: BuildingData) => Promise<void>;
  updateBuilding: (buildingId: string, data: Partial<BuildingData>) => Promise<void>;
  removeBuilding: (buildingId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useFreeholds(groupId: string | null): UseFreeholdsReturn {
  const [freeholds, setFreeholds] = useState<FreeholdWithBuildings[]>([]);
  const [myFreeholdId, setMyFreeholdId] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => groupId !== null);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async (body: Record<string, unknown>) => {
    const response = await apiFetch('/api/group/freeholds', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from freehold API'); }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Freehold request failed (${response.status})`;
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
      const response = await apiFetch(`/api/group/freeholds?group_id=${encodeURIComponent(groupId)}`, {
        credentials: 'include', cache: 'no-store',
      });
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from freehold API'); }
      if (!response.ok) {
        const message = payload && typeof payload === 'object' && 'error' in payload
          && typeof payload.error === 'string' ? payload.error : `Failed to load freeholds (${response.status})`;
        throw new Error(message);
      }
      if (!payload || typeof payload !== 'object' || !('freeholds' in payload)
        || !Array.isArray(payload.freeholds) || !('myFreeholdId' in payload)
        || (payload.myFreeholdId !== null && typeof payload.myFreeholdId !== 'string')) {
        throw new Error('Invalid freehold response');
      }
      setFreeholds(payload.freeholds as FreeholdWithBuildings[]);
      setMyFreeholdId(payload.myFreeholdId);
    } catch (err) {
      console.error('Error fetching freeholds:', err);
      setError(err instanceof Error ? err.message : 'Failed to load freeholds');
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

  const myFreehold = freeholds.find(freehold => freehold.id === myFreeholdId) || null;

  const createFreehold = async (data: FreeholdData) => {
    if (!groupId) throw new Error('No clan selected');

    await callApi({
      action: 'create_freehold', group_id: groupId,
      freehold: {
        name: data.name, node_name: data.node_name, region: data.region,
        coordinates: data.coordinates, size: data.size, is_public: data.is_public,
        description: data.description,
      },
    });
    await fetchData();
  };

  const updateFreehold = async (id: string, data: Partial<FreeholdData>) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_freehold', group_id: groupId, freehold_id: id, changes: data });
    await fetchData();
  };

  const deleteFreehold = async (id: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'delete_freehold', group_id: groupId, freehold_id: id });
    await fetchData();
  };

  const addBuilding = async (freeholdId: string, data: BuildingData) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'add_building', group_id: groupId, freehold_id: freeholdId, building: data });
    await fetchData();
  };

  const updateBuilding = async (buildingId: string, data: Partial<BuildingData>) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'update_building', group_id: groupId, building_id: buildingId, changes: data });
    await fetchData();
  };

  const removeBuilding = async (buildingId: string) => {
    if (!groupId) throw new Error('No clan selected');
    await callApi({ action: 'remove_building', group_id: groupId, building_id: buildingId });
    await fetchData();
  };

  return {
    freeholds,
    myFreehold,
    loading,
    error,
    createFreehold,
    updateFreehold,
    deleteFreehold,
    addBuilding,
    updateBuilding,
    removeBuilding,
    refresh: fetchData,
  };
}
