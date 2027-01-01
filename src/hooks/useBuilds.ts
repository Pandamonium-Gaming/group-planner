'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import {
  BuildWithDetails,
  BuildComment,
  BuildVisibility,
} from '@/lib/types';

export interface BuildData {
  name: string;
  description?: string;
  primary_archetype: string;
  secondary_archetype?: string;
  skills?: Record<string, unknown>[];
  augments?: Record<string, unknown>[];
  equipment?: Record<string, unknown>;
  stats?: Record<string, unknown>;
  tags?: string[];
  role?: string;
  visibility?: BuildVisibility;
}

interface UseBuildsReturn {
  builds: BuildWithDetails[];
  myBuilds: BuildWithDetails[];
  guildBuilds: BuildWithDetails[];
  publicBuilds: BuildWithDetails[];
  loading: boolean;
  error: string | null;
  createBuild: (data: BuildData) => Promise<string>;
  updateBuild: (id: string, data: Partial<BuildData>) => Promise<void>;
  deleteBuild: (id: string) => Promise<void>;
  copyBuild: (id: string) => Promise<string>;
  likeBuild: (id: string) => Promise<void>;
  unlikeBuild: (id: string) => Promise<void>;
  addComment: (buildId: string, content: string, parentId?: string) => Promise<void>;
  getComments: (buildId: string) => Promise<BuildComment[]>;
  refresh: () => Promise<void>;
}

export function useBuilds(groupId: string | null): UseBuildsReturn {
  const [builds, setBuilds] = useState<BuildWithDetails[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  const callBuildsApi = useCallback(
    async <T>(
      path: string,
      init?: RequestInit,
      defaultError = 'Request failed'
    ): Promise<T> => {
      const response = await apiFetch(path, {
        credentials: 'include',
        cache: 'no-store',
        ...init,
      });

      if (!response.ok) {
        let message = defaultError;
        try {
          const payload = (await response.json()) as { error?: string };
          if (payload.error) {
            message = payload.error;
          }
        } catch {
          // Ignore parse failures and keep default message
        }

        throw new Error(message);
      }

      return (await response.json()) as T;
    },
    []
  );

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const query = groupId ? `?group_id=${encodeURIComponent(groupId)}` : '';
      const payload = await callBuildsApi<{ builds: BuildWithDetails[]; current_user_id: string | null }>(
        `/api/group/builds${query}`,
        { method: 'GET' },
        'Failed to load builds'
      );

      if (!Array.isArray(payload.builds)) throw new Error('Invalid builds response');
      setBuilds(payload.builds);
      setCurrentUserId(payload.current_user_id);
    } catch (err) {
      console.error('Error fetching builds:', err);
      setBuilds([]);
      setCurrentUserId(null);
      setError(err instanceof Error ? err.message : 'Failed to load builds');
    } finally {
      setLoading(false);
    }
  }, [callBuildsApi, groupId]);

  useEffect(() => {
    const timerId = setTimeout(() => {
      void fetchData();
    }, 0);

    return () => clearTimeout(timerId);
  }, [fetchData]);

  const myBuilds = builds.filter((b) => b.created_by === currentUserId);
  const guildBuilds = builds.filter((b) => b.visibility === 'guild' && (b.group_id ?? b.clan_id) === groupId);
  const publicBuilds = builds.filter((b) => b.visibility === 'public');

  const createBuild = async (data: BuildData): Promise<string> => {
    const payload = await callBuildsApi<{ build?: { id?: string } }>(
      '/api/group/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', group_id: groupId, data }),
      },
      'Failed to create build'
    );

    if (!payload.build?.id) throw new Error('Failed to create build');
    await fetchData();
    return payload.build.id;
  };

  const updateBuild = async (id: string, data: Partial<BuildData>) => {
    await callBuildsApi<{ success: boolean }>(
      '/api/group/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update', id, data }),
      },
      'Failed to update build'
    );
    await fetchData();
  };

  const deleteBuild = async (id: string) => {
    await callBuildsApi<{ success: boolean }>(
      '/api/group/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id }),
      },
      'Failed to delete build'
    );
    await fetchData();
  };

  const copyBuild = async (id: string): Promise<string> => {
    const payload = await callBuildsApi<{ build?: { id?: string } }>(
      '/api/group/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'copy', id, group_id: groupId }),
      },
      'Failed to copy build'
    );
    if (!payload.build?.id) throw new Error('Failed to copy build');
    await fetchData();
    return payload.build.id;
  };

  const likeBuild = async (id: string) => {
    await callBuildsApi<{ success: boolean }>(
      '/api/group/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'like', id }),
      },
      'Failed to like build'
    );
    await fetchData();
  };

  const unlikeBuild = async (id: string) => {
    await callBuildsApi<{ success: boolean }>(
      '/api/group/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unlike', id }),
      },
      'Failed to unlike build'
    );
    await fetchData();
  };

  const addComment = async (buildId: string, content: string, parentId?: string) => {
    await callBuildsApi<{ success: boolean }>(
      '/api/group/builds',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add_comment',
          build_id: buildId,
          content,
          parent_id: parentId,
        }),
      },
      'Failed to add comment'
    );
  };

  const getComments = async (buildId: string): Promise<BuildComment[]> => {
    const query = `?comments_for=${encodeURIComponent(buildId)}`;
    const payload = await callBuildsApi<{ comments: BuildComment[] }>(
      `/api/group/builds${query}`,
      { method: 'GET' },
      'Failed to load comments'
    );
    if (!Array.isArray(payload.comments)) throw new Error('Invalid comments response');
    return payload.comments;
  };

  return {
    builds,
    myBuilds,
    guildBuilds,
    publicBuilds,
    loading,
    error,
    createBuild,
    updateBuild,
    deleteBuild,
    copyBuild,
    likeBuild,
    unlikeBuild,
    addComment,
    getComments,
    refresh: fetchData,
  };
}
