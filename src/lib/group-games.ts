import { apiFetch } from '@/lib/apiFetch';

export interface GroupGameInfo {
  game_slug: string;
  archived: boolean;
}

async function fetchGroupGamesViaApi(groupId: string): Promise<GroupGameInfo[]> {
  const response = await apiFetch(`/api/group/games?group_id=${encodeURIComponent(groupId)}`, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(payload.error || `Failed to fetch group games (${response.status})`);
  }

  const payload = (await response.json()) as { games?: GroupGameInfo[] };
  if (!Array.isArray(payload.games) || !payload.games.every(game =>
    typeof game.game_slug === 'string' && typeof game.archived === 'boolean')) {
    throw new Error('Invalid group games API response');
  }
  return payload.games;
}

async function updateGroupGameViaApi(groupId: string, gameSlug: string, method: 'POST' | 'DELETE' | 'PATCH', archived?: boolean) {
  const response = await apiFetch('/api/group/games', {
    method, credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ groupId, gameSlug, ...(archived === undefined ? {} : { archived }) }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(payload.error || `Failed to update group game (${response.status})`);
  }
  return true;
}

/**
 * Get all enabled games for a group (excludes archived games by default)
 * Returns all available games if none have been explicitly configured
 */
export async function getGroupGames(groupId: string, includeArchived = false): Promise<string[]> {
  const games = await fetchGroupGamesViaApi(groupId);
  return games.filter(game => includeArchived || !game.archived).map(game => game.game_slug);
}

/**
 * Get all games with their archived status for a group
 */
export async function getGroupGamesWithStatus(groupId: string): Promise<GroupGameInfo[]> {
  return fetchGroupGamesViaApi(groupId);
}

/**
 * Add a game to a group (admin only)
 */
export async function addGameToGroup(groupId: string, gameSlug: string): Promise<boolean> {
  try {
    return await updateGroupGameViaApi(groupId, gameSlug, 'POST');
  } catch (err) {
    console.error('Error adding game to group:', err);
    return false;
  }
}

/**
 * Permanently delete an archived game's data for a group (admin only, server-validated).
 */
export async function deleteGameForGroup(
  groupId: string,
  gameSlug: string,
  confirmName: string,
): Promise<{ ok: true } | { ok: false; code: string | null }> {
  try {
    const response = await apiFetch('/api/group/games', {
      method: 'DELETE',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId, gameSlug, confirmName }),
    });
    if (response.ok) return { ok: true };
    let code: string | null = null;
    try {
      const payload = (await response.json()) as { code?: unknown };
      code = typeof payload.code === 'string' ? payload.code : null;
    } catch {
      code = null;
    }
    return { ok: false, code };
  } catch (err) {
    console.error('Error deleting game for group:', err);
    return { ok: false, code: null };
  }
}

/**
 * Archive a game for a group (admin only)
 * Archived games are hidden from the UI but all data is preserved
 */
export async function archiveGameForGroup(groupId: string, gameSlug: string): Promise<boolean> {
  try {
    return await updateGroupGameViaApi(groupId, gameSlug, 'PATCH', true);
  } catch (err) {
    console.error('Error archiving game for group:', err);
    return false;
  }
}

/**
 * Unarchive a game for a group (admin only)
 */
export async function unarchiveGameForGroup(groupId: string, gameSlug: string): Promise<boolean> {
  try {
    return await updateGroupGameViaApi(groupId, gameSlug, 'PATCH', false);
  } catch (err) {
    console.error('Error unarchiving game for group:', err);
    return false;
  }
}

/**
 * Check if a game is archived for a group
 */
export async function isGameArchived(groupId: string, gameSlug: string): Promise<boolean> {
  const games = await fetchGroupGamesViaApi(groupId);
  return games.find(game => game.game_slug === gameSlug)?.archived ?? false;
}
