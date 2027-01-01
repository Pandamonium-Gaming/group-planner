import { getPrisma } from '@/server/data/prisma';
import { GAMES, type GameId } from '@/lib/games';
import { AdminError, type AdminErrorCode } from '@/server/admin-errors';
import { groupLock, memberId } from './member-request';

export class GameDeletionError extends AdminError {
  constructor(code: AdminErrorCode, readonly status: number) { super(code); }
}

export async function deleteStandaloneGroupGame(userId: string, groupId: string, gameSlug: string, confirmName: string) {
  memberId(groupId);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    // Match the database function's group-first locks and serialize other standalone group mutations.
    await tx.$queryRaw`SELECT id FROM public.groups WHERE id = ${groupId}::uuid FOR UPDATE`;
    const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
    if (membership?.role !== 'admin') throw new GameDeletionError('game_forbidden', 403);
    if (!Object.hasOwn(GAMES, gameSlug)) throw new GameDeletionError('game_not_found', 404);
    const configured = await tx.group_games.findUnique({ where: { group_id_game_slug: { group_id: groupId, game_slug: gameSlug } } });
    if (!configured) throw new GameDeletionError('game_not_found', 404);
    if (!configured.archived) throw new GameDeletionError('game_not_archived', 409);
    const expected = GAMES[gameSlug as GameId].name;
    if (confirmName !== expected) throw new GameDeletionError('game_confirmation', 400);
    const slugs = gameSlug === 'starcitizen' ? ['starcitizen', 'star-citizen'] : [gameSlug];
    if (!await tx.group_games.count({ where: { group_id: groupId, game_slug: { notIn: slugs } } })) {
      throw new GameDeletionError('game_last', 409);
    }
    await tx.$executeRaw`SELECT public.delete_group_game(${groupId}::uuid, ${gameSlug}::text, ${confirmName}::text, ${expected}::text, ${userId}::uuid)`;
    return { success: true };
  }, { timeout: 15000 });
}
