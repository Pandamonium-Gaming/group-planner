import { Prisma } from '@prisma/client';
import type { CharacterTransfer, TransferPreview } from '@/lib/characterTransfer';
import { createCharacterTransfer, TRANSFER_MAX_CHARACTERS } from '@/lib/characterTransfer';
import { getPrisma } from '@/server/data/prisma';
import { groupLock, MemberRequestError, memberId } from './member-request';

const transferGames = new Set(['aoc', 'wowforever', 'starcitizen', 'ror']);

function transferGame(value: string) {
  if (!transferGames.has(value)) throw new MemberRequestError(400, 'Invalid game');
  return value;
}

async function requireAdministrator(tx: Prisma.TransactionClient, groupId: string, userId: string) {
  const membership = await tx.group_members.findUnique({
    where: { group_id_user_id: { group_id: groupId, user_id: userId } },
    select: { role: true },
  });
  if (membership?.role !== 'admin') throw new MemberRequestError(403, 'Forbidden');
}

export async function exportStandaloneCharacterTransfer(actorId: string, rawGroupId: string, rawGame: string): Promise<CharacterTransfer> {
  const groupId = memberId(rawGroupId);
  const gameSlug = transferGame(rawGame);
  return getPrisma().$transaction(async tx => {
    await requireAdministrator(tx, groupId, actorId);
    const game = await tx.group_games.findUnique({
      where: { group_id_game_slug: { group_id: groupId, game_slug: gameSlug } },
      select: { game_slug: true },
    });
    if (!game) throw new MemberRequestError(404, 'Game not found in group');
    const rows = await tx.members.findMany({
      where: { group_id: groupId, game_slug: gameSlug },
      orderBy: { id: 'asc' },
      take: TRANSFER_MAX_CHARACTERS + 1,
      include: {
        users: { select: { discord_id: true, display_name: true, discord_username: true } },
        member_professions: { select: { profession: true, rank: true, artisan_level: true, quality_score: true } },
        character_ships: { select: { ship_id: true, ownership_type: true, notes: true } },
      },
    });
    if (rows.length > TRANSFER_MAX_CHARACTERS) throw new MemberRequestError(413, 'Export exceeds the character limit or could not be read completely');
    return createCharacterTransfer(gameSlug, rows.map(({ users, ...row }) => ({ ...row, owner: users })));
  }, { isolationLevel: 'RepeatableRead' });
}

export async function importStandaloneCharacterTransfer(
  actorId: string,
  rawGroupId: string,
  rawGame: string,
  document: CharacterTransfer,
  apply: boolean,
  expectedToken: string | null,
): Promise<TransferPreview> {
  const groupId = memberId(rawGroupId);
  const gameSlug = transferGame(rawGame);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, actorId);
    await tx.$queryRaw`SELECT id FROM public.groups WHERE id = ${groupId}::uuid FOR UPDATE`;
    await requireAdministrator(tx, groupId, actorId);
    const game = await tx.group_games.findUnique({
      where: { group_id_game_slug: { group_id: groupId, game_slug: gameSlug } },
      select: { archived: true },
    });
    if (!game) throw new MemberRequestError(404, 'Game not found in group');
    if (game.archived) throw new MemberRequestError(409, 'Cannot import into an archived game');
    try {
      const rows = await tx.$queryRaw<{ result: unknown }[]>(Prisma.sql`
        SELECT public.transfer_group_characters(
          ${groupId}::uuid, ${gameSlug}::text, ${JSON.stringify(document)}::jsonb,
          ${apply}::boolean, ${expectedToken}::text
        ) AS result`);
      const result = rows[0]?.result;
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid character import result');
      const preview = result as Partial<TransferPreview>;
      if (typeof preview.token !== 'string' || !Array.isArray(preview.warnings) ||
        !Number.isInteger(preview.create_count) || !Number.isInteger(preview.update_count) ||
        preview.warnings.some(warning => !warning || typeof warning !== 'object' ||
          typeof warning.name !== 'string' || (warning.owner !== null && typeof warning.owner !== 'string'))) {
        throw new Error('Invalid character import result');
      }
      return preview as TransferPreview;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2010') {
        if (error.message.includes('Import preview is stale')) {
          throw new MemberRequestError(409, 'Import preview is stale. Upload the file and preview it again.');
        }
        console.error('[character-transfer] Standalone import rejected:', error);
        throw new MemberRequestError(409, 'Import could not be applied. Preview again and check the target group.');
      }
      throw error;
    }
  }, { timeout: 15000 });
}
