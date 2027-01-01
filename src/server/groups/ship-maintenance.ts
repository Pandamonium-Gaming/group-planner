import { getPrisma } from '@/server/data/prisma';
import { isStarCitizenSlug } from '@/lib/games';
import { groupLock, MemberRequestError, memberId } from './member-request';
import { syncStandaloneSubscriberShips } from './subscriber-service';

export async function maintainStandaloneCharacterShips(characterId: string) {
  memberId(characterId);
  const database = getPrisma();
  const character = await database.members.findUnique({ where: { id: characterId }, select: { group_id: true } });
  if (!character?.group_id) throw new MemberRequestError(404, 'Character group not found');
  const groupId = character.group_id;
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, null);
    const current = await tx.members.findFirst({ where: { id: characterId, group_id: groupId, game_slug: 'starcitizen' } });
    if (!current) throw new MemberRequestError(404, 'Star Citizen character not found');
    const configured = await tx.group_games.findMany({ where: { group_id: groupId } });
    if (configured.length && !configured.some(game => isStarCitizenSlug(game.game_slug) && !game.archived)) {
      return { skipped: true };
    }
    const pledged = await tx.character_ships.findMany({ where: { character_id: characterId, ownership_type: 'pledged' }, select: { ship_id: true } });
    const mappings = await tx.sc_loaner_matrix.findMany({ where: { pledged_ship: { in: pledged.map(ship => ship.ship_id) } }, select: { loaner_ship: true } });
    const expected = [...new Set(mappings.map(row => row.loaner_ship))];
    await tx.character_ships.deleteMany({ where: {
      character_id: characterId, ownership_type: 'loaner', notes: { startsWith: 'Auto-granted loaner' }, ship_id: { notIn: expected },
    } });
    await tx.character_ships.createMany({ data: expected.map(shipId => ({
      character_id: characterId, ship_id: shipId, ownership_type: 'loaner', notes: 'Auto-granted loaner (cron reconciliation)',
    })), skipDuplicates: true });
    await syncStandaloneSubscriberShips(tx, characterId, current.subscriber_tier);
    return { skipped: false };
  }, { timeout: 15000 });
}

export async function runStandaloneShipMaintenance() {
  const characters = await getPrisma().members.findMany({ where: { game_slug: 'starcitizen' }, select: { id: true } });
  let updated = 0;
  let skipped = 0;
  let failed = 0;
  for (const character of characters) {
    try {
      const result = await maintainStandaloneCharacterShips(character.id);
      if (result.skipped) skipped++;
      else updated++;
    } catch (error) {
      failed++;
      console.error('[ships] Standalone maintenance failed for character:', character.id, error);
    }
  }
  return { success: failed === 0, processed: characters.length, updated, skipped, failed };
}
