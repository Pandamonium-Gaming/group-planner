'use client';

import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { getClientAuthStack } from '@/lib/authStack';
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
  const canUseV2Api = getClientAuthStack() === 'v2';

  const callApi = useCallback(async (body: Record<string, unknown>) => {
    const response = await fetch('/api/group/freeholds', {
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
      if (canUseV2Api) {
        const response = await fetch(`/api/group/freeholds?group_id=${encodeURIComponent(groupId)}`, {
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
        return;
      }

      const { data, error: fetchError } = await supabase
        .from('freeholds')
        .select(`
          *,
          freehold_buildings (*),
          users:owner_id (display_name),
          members:owner_character_id (name)
        `)
        .eq('group_id', groupId)
        .order('name', { ascending: true })
        .order('id', { ascending: true });

      if (fetchError) throw fetchError;

      const transformed = (data || []).map((f) => ({
        ...f,
        buildings: f.freehold_buildings || [],
        owner: f.users,
        owner_character: f.members,
      })) as FreeholdWithBuildings[];

      setFreeholds(transformed);
      setMyFreeholdId(null);
    } catch (err) {
      console.error('Error fetching freeholds:', err);
      setError(err instanceof Error ? err.message : 'Failed to load freeholds');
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

  const myFreehold = freeholds.find(freehold => freehold.id === myFreeholdId) || null;

  const createFreehold = async (data: FreeholdData) => {
    if (!groupId) throw new Error('No clan selected');

    if (canUseV2Api) {
      await callApi({
        action: 'create_freehold', group_id: groupId,
        freehold: {
          name: data.name, node_name: data.node_name, region: data.region,
          coordinates: data.coordinates, size: data.size, is_public: data.is_public,
          description: data.description,
        },
      });
      await fetchData();
      return;
    }

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('Not authenticated');

    const { error: insertError } = await supabase
      .from('freeholds')
      .insert({
        group_id: groupId,
        owner_id: user.id,
        ...data,
      });

    if (insertError) throw insertError;
    await fetchData();
  };

  const updateFreehold = async (id: string, data: Partial<FreeholdData>) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'update_freehold', group_id: groupId, freehold_id: id, changes: data });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('freeholds')
      .update({ ...data, updated_at: new Date().toISOString() })
      .eq('id', id);

    if (updateError) throw updateError;
    await fetchData();
  };

  const deleteFreehold = async (id: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'delete_freehold', group_id: groupId, freehold_id: id });
      await fetchData();
      return;
    }
    const { error: deleteError } = await supabase
      .from('freeholds')
      .delete()
      .eq('id', id);

    if (deleteError) throw deleteError;
    await fetchData();
  };

  const addBuilding = async (freeholdId: string, data: BuildingData) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'add_building', group_id: groupId, freehold_id: freeholdId, building: data });
      await fetchData();
      return;
    }
    const { error: insertError } = await supabase
      .from('freehold_buildings')
      .insert({
        freehold_id: freeholdId,
        ...data,
      });

    if (insertError) throw insertError;
    await fetchData();
  };

  const updateBuilding = async (buildingId: string, data: Partial<BuildingData>) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'update_building', group_id: groupId, building_id: buildingId, changes: data });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('freehold_buildings')
      .update(data)
      .eq('id', buildingId);

    if (updateError) throw updateError;
    await fetchData();
  };

  const removeBuilding = async (buildingId: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'remove_building', group_id: groupId, building_id: buildingId });
      await fetchData();
      return;
    }
    const { error: deleteError } = await supabase
      .from('freehold_buildings')
      .delete()
      .eq('id', buildingId);

    if (deleteError) throw deleteError;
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
