'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { NodeCitizenship, NodeDistribution, NodeType, NodeStage } from '@/lib/types';

// Data for creating/updating citizenship
export interface CitizenshipData {
  node_name: string;
  node_type: NodeType;
  node_stage: NodeStage;
  region?: string;
  is_mayor?: boolean;
  is_council_member?: boolean;
}

interface UseNodeCitizenshipsReturn {
  citizenships: NodeCitizenship[];
  distribution: NodeDistribution[];
  loading: boolean;
  error: string | null;
  // Actions
  setCitizenship: (characterId: string, data: CitizenshipData) => Promise<void>;
  removeCitizenship: (characterId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useNodeCitizenships(groupId: string | null): UseNodeCitizenshipsReturn {
  const [citizenships, setCitizenships] = useState<NodeCitizenship[]>([]);
  const [distribution, setDistribution] = useState<NodeDistribution[]>([]);
  const [loading, setLoading] = useState(() => groupId !== null);
  const [error, setError] = useState<string | null>(null);

  const callApi = useCallback(async (body?: Record<string, unknown>) => {
    const response = await apiFetch(body
      ? '/api/group/citizenships'
      : `/api/group/citizenships?group_id=${encodeURIComponent(groupId || '')}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'include',
      cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('Invalid JSON response from citizenship API'); }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Citizenship request failed (${response.status})`;
      throw new Error(message);
    }
    return payload;
  }, []);

  // Fetch all citizenships for clan members
  const fetchData = useCallback(async () => {
    if (!groupId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const payload = await callApi() as { citizenships?: unknown };
      if (!Array.isArray(payload.citizenships)
        || payload.citizenships.some(row => !row || typeof row !== 'object' || !('character_id' in row))) {
        throw new Error('Invalid citizenship response');
      }
      const cleanCitizenships = payload.citizenships as NodeCitizenship[];

      setCitizenships(cleanCitizenships);

      // Calculate distribution from citizenships
      const distMap = new Map<string, NodeDistribution>();
      for (const c of cleanCitizenships) {
        const key = c.node_name;
        if (!distMap.has(key)) {
          distMap.set(key, {
            group_id: groupId,
            node_name: c.node_name,
            node_type: c.node_type,
            node_stage: c.node_stage,
            citizen_count: 0,
            has_mayor: false,
            citizen_names: [],
          });
        }
        const dist = distMap.get(key)!;
        dist.citizen_count++;
        if (c.is_mayor) dist.has_mayor = true;
      }

      setDistribution(Array.from(distMap.values()));
    } catch (err) {
      console.error('Error fetching node citizenships:', err);
      setError(err instanceof Error ? err.message : 'Failed to load citizenships');
    } finally {
      setLoading(false);
    }
  }, [callApi, groupId]);

  // Initial fetch
  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  // Set or update citizenship for a character
  const setCitizenship = async (characterId: string, data: CitizenshipData) => {
    try {
      if (!groupId) throw new Error('No clan selected');
      await callApi({
        action: 'set_citizenship',
        group_id: groupId,
        character_id: characterId,
        citizenship: data,
      });
      await fetchData();
    } catch (err) {
      console.error('Error setting citizenship:', err);
      setError(err instanceof Error ? err.message : 'Failed to update citizenship');
      throw err;
    }
  };

  // Remove citizenship from a character
  const removeCitizenship = async (characterId: string) => {
    try {
      if (!groupId) throw new Error('No clan selected');
      await callApi({ action: 'remove_citizenship', group_id: groupId, character_id: characterId });
      await fetchData();
    } catch (err) {
      console.error('Error removing citizenship:', err);
      setError(err instanceof Error ? err.message : 'Failed to remove citizenship');
      throw err;
    }
  };

  return {
    citizenships,
    distribution,
    loading,
    error,
    setCitizenship,
    removeCitizenship,
    refresh: fetchData,
  };
}
