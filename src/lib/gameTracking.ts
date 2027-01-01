import { apiFetch } from '@/lib/apiFetch';
import { GameId } from '@/lib/games';

interface UserGroupForGame {
  id: string;
  slug: string;
  name: string;
  game: GameId;
  role: string;
  isCreator: boolean;
  group_icon_url: string | null;
}

/**
 * Track which games a user participates in
 */
export async function addUserGame(gameId: GameId) {
  const response = await apiFetch('/api/me/games', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game: gameId }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(payload.error || `Failed to track selected game (${response.status})`);
  }
}

/**
 * Get all games a user is in
 */
export async function getUserGames(): Promise<GameId[]> {
  const response = await apiFetch('/api/me/games');
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(payload.error || `Failed to load tracked games (${response.status})`);
  }
  const payload = await response.json() as { games: GameId[] };
  return payload.games;
}

/**
 * Get a user's clans for a specific game
 */
export async function getUserGroupsForGame(
  gameId: GameId
): Promise<UserGroupForGame[]> {
  const response = await apiFetch('/api/groups/mine');
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(payload.error || `Failed to load groups (${response.status})`);
  }
  const payload = await response.json() as { groups: UserGroupForGame[] };
  return payload.groups.filter(group => group.game === gameId);
}
