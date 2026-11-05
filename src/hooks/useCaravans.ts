'use client';

import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { getClientAuthStack } from '@/lib/authStack';
import {
  CaravanEventWithDetails,
  CaravanType,
  CaravanStatus,
} from '@/lib/types';

export interface CaravanData {
  title: string;
  description?: string;
  caravan_type: CaravanType;
  origin_node: string;
  destination_node: string;
  departure_at: string;
  estimated_arrival_at?: string;
  cargo_description?: string;
  cargo_value?: number;
  min_escorts?: number;
  max_escorts?: number;
  escort_reward_gold?: number;
  escort_reward_dkp?: number;
}

export interface WaypointData {
  order_index: number;
  location_name: string;
  notes?: string;
  is_danger_zone?: boolean;
  estimated_time_minutes?: number;
}

interface UseCaravansReturn {
  caravans: CaravanEventWithDetails[];
  upcomingCaravans: CaravanEventWithDetails[];
  loading: boolean;
  error: string | null;
  createCaravan: (data: CaravanData) => Promise<string>;
  updateCaravan: (id: string, data: Partial<CaravanData>) => Promise<void>;
  updateStatus: (id: string, status: CaravanStatus) => Promise<void>;
  cancelCaravan: (id: string) => Promise<void>;
  signUpAsEscort: (caravanId: string, characterId: string, role?: string) => Promise<void>;
  withdrawEscort: (caravanId: string, characterId: string) => Promise<void>;
  confirmEscort: (escortId: string) => Promise<void>;
  addWaypoint: (caravanId: string, data: WaypointData) => Promise<void>;
  removeWaypoint: (waypointId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useCaravans(groupId: string | null): UseCaravansReturn {
  const [caravans, setCaravans] = useState<CaravanEventWithDetails[]>([]);
  const [loading, setLoading] = useState(() => groupId !== null);
  const [error, setError] = useState<string | null>(null);
  const canUseV2Api = getClientAuthStack() === 'v2';

  const callApi = useCallback(async (body: Record<string, unknown>) => {
    const response = await fetch('/api/group/caravans', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from caravan API'); }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Caravan request failed (${response.status})`;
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
        const response = await fetch(`/api/group/caravans?group_id=${encodeURIComponent(groupId)}`, {
          credentials: 'include', cache: 'no-store',
        });
        let payload: unknown;
        try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from caravan API'); }
        if (!response.ok) {
          const message = payload && typeof payload === 'object' && 'error' in payload
            && typeof payload.error === 'string' ? payload.error : `Failed to load caravans (${response.status})`;
          throw new Error(message);
        }
        if (!payload || typeof payload !== 'object' || !('caravans' in payload) || !Array.isArray(payload.caravans)) {
          throw new Error('Invalid caravan response');
        }
        setCaravans(payload.caravans as CaravanEventWithDetails[]);
        return;
      }

      const { data, error: fetchError } = await supabase
        .from('caravan_events')
        .select(`
          *,
          caravan_escorts (
            *,
            members:character_id (name)
          ),
          caravan_waypoints (*)
        `)
        .eq('group_id', groupId)
        .order('departure_at', { ascending: true });

      if (fetchError) throw fetchError;

      const transformed = [...(data || [])]
        .sort((a, b) => Date.parse(a.departure_at) - Date.parse(b.departure_at) || a.id.localeCompare(b.id))
        .map((c) => ({
          ...c,
          escorts: (c.caravan_escorts || []).map((e: Record<string, unknown>) => ({
            ...e,
            character: e.members,
          })),
          waypoints: (c.caravan_waypoints || []).sort((a: { id: string; order_index: number }, b: { id: string; order_index: number }) =>
            a.order_index - b.order_index || a.id.localeCompare(b.id)),
        })) as CaravanEventWithDetails[];

      setCaravans(transformed);
    } catch (err) {
      console.error('Error fetching caravans:', err);
      setError(err instanceof Error ? err.message : 'Failed to load caravans');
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

  const now = new Date();
  const upcomingCaravans = caravans.filter((c) => 
    new Date(c.departure_at) > now && 
    !['completed', 'failed', 'cancelled'].includes(c.status)
  );

  const createCaravan = async (data: CaravanData): Promise<string> => {
    if (!groupId) throw new Error('No clan selected');

    if (canUseV2Api) {
      const payload = await callApi({ action: 'create_caravan', group_id: groupId, caravan: data });
      if (!payload || typeof payload !== 'object' || !('id' in payload) || typeof payload.id !== 'string') {
        throw new Error('Invalid caravan creation response');
      }
      await fetchData();
      return payload.id;
    }

    const { data: { user } } = await supabase.auth.getUser();
    
    // Destructure escortRequirements (not a DB column) from data to prevent insert error
    const { escortRequirements, ...caravanData } = data as CaravanData & { escortRequirements?: unknown };

    const { data: newCaravan, error: insertError } = await supabase
      .from('caravan_events')
      .insert({
        group_id: groupId,
        created_by: user?.id,
        ...caravanData,
      })
      .select()
      .single();

    if (insertError) throw insertError;
    await fetchData();
    return newCaravan.id;
  };

  const updateCaravan = async (id: string, data: Partial<CaravanData>) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'update_caravan', group_id: groupId, caravan_id: id, changes: data });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('caravan_events')
      .update({ ...data, updated_at: new Date().toISOString() })
      .eq('id', id);

    if (updateError) throw updateError;
    await fetchData();
  };

  const updateStatus = async (id: string, status: CaravanStatus) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'update_status', group_id: groupId, caravan_id: id, status });
      await fetchData();
      return;
    }
    const updates: Record<string, unknown> = {
      status,
      updated_at: new Date().toISOString(),
    };

    if (status === 'completed' || status === 'failed') {
      updates.completed_at = new Date().toISOString();
    }

    const { error: updateError } = await supabase
      .from('caravan_events')
      .update(updates)
      .eq('id', id);

    if (updateError) throw updateError;
    await fetchData();
  };

  const cancelCaravan = async (id: string) => {
    await updateStatus(id, 'cancelled');
  };

  const signUpAsEscort = async (caravanId: string, characterId: string, role = 'escort') => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({
        action: 'sign_up_as_escort', group_id: groupId,
        caravan_id: caravanId, character_id: characterId, role,
      });
      await fetchData();
      return;
    }
    const { data: { user } } = await supabase.auth.getUser();

    const { error: insertError } = await supabase
      .from('caravan_escorts')
      .insert({
        caravan_id: caravanId,
        character_id: characterId,
        user_id: user?.id,
        role,
      });

    if (insertError) throw insertError;
    await fetchData();
  };

  const withdrawEscort = async (caravanId: string, characterId: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({
        action: 'withdraw_escort', group_id: groupId,
        caravan_id: caravanId, character_id: characterId,
      });
      await fetchData();
      return;
    }
    const { error: deleteError } = await supabase
      .from('caravan_escorts')
      .delete()
      .eq('caravan_id', caravanId)
      .eq('character_id', characterId);

    if (deleteError) throw deleteError;
    await fetchData();
  };

  const confirmEscort = async (escortId: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'confirm_escort', group_id: groupId, escort_id: escortId });
      await fetchData();
      return;
    }
    const { error: updateError } = await supabase
      .from('caravan_escorts')
      .update({ confirmed: true })
      .eq('id', escortId);

    if (updateError) throw updateError;
    await fetchData();
  };

  const addWaypoint = async (caravanId: string, data: WaypointData) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'add_waypoint', group_id: groupId, caravan_id: caravanId, waypoint: data });
      await fetchData();
      return;
    }
    const { error: insertError } = await supabase
      .from('caravan_waypoints')
      .insert({
        caravan_id: caravanId,
        ...data,
      });

    if (insertError) throw insertError;
    await fetchData();
  };

  const removeWaypoint = async (waypointId: string) => {
    if (canUseV2Api) {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'remove_waypoint', group_id: groupId, waypoint_id: waypointId });
      await fetchData();
      return;
    }
    const { error: deleteError } = await supabase
      .from('caravan_waypoints')
      .delete()
      .eq('id', waypointId);

    if (deleteError) throw deleteError;
    await fetchData();
  };

  return {
    caravans,
    upcomingCaravans,
    loading,
    error,
    createCaravan,
    updateCaravan,
    updateStatus,
    cancelCaravan,
    signUpAsEscort,
    withdrawEscort,
    confirmEscort,
    addWaypoint,
    removeWaypoint,
    refresh: fetchData,
  };
}
