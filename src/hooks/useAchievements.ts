'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import {
  ClanAchievementWithDefinition,
  AchievementDefinition,
  AchievementCategory,
} from '@/lib/types';

interface UseAchievementsReturn {
  achievements: ClanAchievementWithDefinition[];
  definitions: AchievementDefinition[];
  unlockedCount: number;
  totalPoints: number;
  loading: boolean;
  error: string | null;
  getByCategory: (category: AchievementCategory) => ClanAchievementWithDefinition[];
  updateProgress: (achievementId: string, value: number) => Promise<void>;
  refresh: () => Promise<void>;
}

export function useAchievements(groupId: string | null): UseAchievementsReturn {
  const [achievements, setAchievements] = useState<ClanAchievementWithDefinition[]>([]);
  const [definitions, setDefinitions] = useState<AchievementDefinition[]>([]);
  const [loading, setLoading] = useState(() => groupId !== null);
  const [error, setError] = useState<string | null>(null);

  const request = useCallback(async (body?: Record<string, unknown>) => {
    const response = await apiFetch(body ? '/api/group/achievements/sync' : `/api/group/achievements/sync?group_id=${encodeURIComponent(groupId || '')}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'include',
      cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error('Invalid JSON response from achievements API');
    }
    if (!response.ok) {
      const message = payload && typeof payload === 'object' && 'error' in payload
        && typeof payload.error === 'string' ? payload.error : `Achievement request failed (${response.status})`;
      throw new Error(message);
    }
    return payload;
  }, [groupId]);

  const fetchData = useCallback(async () => {
    if (!groupId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const payload = await request() as { achievements?: ClanAchievementWithDefinition[] };
      if (!Array.isArray(payload.achievements) || payload.achievements.some(row => !row?.definition?.id || !row.achievement_id)) {
        throw new Error('Invalid achievement response');
      }
      setAchievements(payload.achievements);
      setDefinitions(payload.achievements.map(row => row.definition));
    } catch (err) {
      console.error('Error fetching achievements:', err);
      setAchievements([]);
      setDefinitions([]);
      setError(err instanceof Error ? err.message : 'Failed to load achievements');
    } finally {
      setLoading(false);
    }
  }, [groupId, request]);

  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  const unlockedCount = achievements.filter((a) => a.is_unlocked).length;
  const totalPoints = achievements
    .filter((a) => a.is_unlocked)
    .reduce((sum, a) => sum + a.definition.points, 0);

  const getByCategory = (category: AchievementCategory) => {
    return achievements.filter((a) => a.definition.category === category);
  };

  const updateProgress = async (achievementId: string, value: number) => {
    if (!groupId) throw new Error('No clan selected');

    const def = definitions.find((d) => d.id === achievementId);
    if (!def) throw new Error('Achievement not found');

    try {
      await request({
        action: 'update_progress',
        group_id: groupId,
        achievement_id: achievementId,
        value,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update achievement';
      setError(message);
      throw err;
    }
    await fetchData();
  };

  return {
    achievements,
    definitions,
    unlockedCount,
    totalPoints,
    loading,
    error,
    getByCategory,
    updateProgress,
    refresh: fetchData,
  };
}
