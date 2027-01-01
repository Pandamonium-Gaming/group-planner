import type { Prisma } from '@prisma/client';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getRoleHierarchy } from '@/lib/permissions';
import { isStarCitizenSlug } from '@/lib/games';
import shipsData from '@/config/games/star-citizen-ships.json';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';
import { shipOverviewCharacterSelect } from './ship-contract';

async function shipAccess(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  const permissions = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!permissions?.role || permissions.role === 'pending') throw new MemberRequestError(403, 'Forbidden');
  return { ...permissions, role: permissions.role };
}

export async function requireShipMutationAccess(tx: Prisma.TransactionClient, userId: string, groupId: string,
  ownerId: string | null, action: 'add' | 'delete' | 'subscriber') {
  const snapshot = await shipAccess(tx, userId, groupId);
  const configuredGames = await tx.group_games.findMany({ where: { group_id: groupId } });
  if (configuredGames.length && !configuredGames.some(row => isStarCitizenSlug(row.game_slug) && !row.archived)) {
    throw new MemberRequestError(409, 'Game is disabled or archived');
  }
  const config = await tx.game_ship_permissions.findUnique({
    where: { group_id_game_slug: { group_id: groupId, game_slug: 'starcitizen' } },
  }) ?? await tx.game_ship_permissions.findUnique({
    where: { group_id_game_slug: { group_id: groupId, game_slug: 'star-citizen' } },
  });
  const hierarchy = getRoleHierarchy();
  const minimum = config?.min_role ?? 'member';
  const minimumLevel = Object.entries(hierarchy).find(([role]) => role === minimum)?.[1];
  if (minimumLevel === undefined) throw new MemberRequestError(409, 'Invalid minimum ship role');
  if (hierarchy[snapshot.role] < minimumLevel) throw new MemberRequestError(403, 'Ship management requires the configured minimum role');
  const own = ownerId === userId;
  if (snapshot.role === 'officer' && !own && ownerId) {
    const owner = await tx.group_members.findUnique({
      where: { group_id_user_id: { group_id: groupId, user_id: ownerId } },
    });
    if (owner && owner.role !== 'member' && owner.role !== 'trial') throw new MemberRequestError(403, 'Officers cannot manage peer or administrator ships');
  }
  const permits = (permission: string) => snapshot.permissions.includes(permission);
  const operation = action === 'subscriber' ? 'edit' : 'delete';
  if (action === 'add' ? !permits('ships_create') || (!own && !permits('ships_edit_any'))
    : !permits(`ships_${operation}_${own ? 'own' : 'any'}`) && !(own && permits(`ships_${operation}_any`))) {
    throw new MemberRequestError(403, 'Forbidden');
  }
}

export async function readStandaloneShips(userId: string, groupId: string, gameSlug = 'starcitizen') {
  memberId(groupId);
  if (gameSlug !== 'starcitizen') throw new MemberRequestError(400, 'Ships require Star Citizen');
  return getPrisma().$transaction(async tx => {
    await shipAccess(tx, userId, groupId);
    const characters = await tx.members.findMany({ where: { group_id: groupId, game_slug: gameSlug },
      select: shipOverviewCharacterSelect, orderBy: [{ is_main: 'desc' }, { name: 'asc' }, { id: 'asc' }] });
    const ships = await tx.character_ships.findMany({ where: { character_id: { in: characters.map(character => character.id) } } });
    return {
      characters: characters.map(character => ({ ...character, professions: [] })),
      ships, ownCharacterIds: characters.filter(character => character.user_id === userId).map(character => character.id),
    };
  });
}

export async function mutateStandaloneShip(userId: string, input: unknown, action: 'add' | 'delete') {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    await shipAccess(tx, userId, groupId);
    const existing = action === 'delete' ? await tx.character_ships.findFirst({
      where: { id: memberId(body.ship_record_id), members: { group_id: groupId } },
    }) : null;
    if (action === 'delete' && !existing) throw new MemberRequestError(404, 'Ship not found');
    const character = await tx.members.findFirst({ where: {
      id: existing?.character_id ?? memberId(body.character_id), group_id: groupId, game_slug: 'starcitizen',
    } });
    if (!character) throw new MemberRequestError(404, 'Star Citizen character not found');
    await requireShipMutationAccess(tx, userId, groupId, character.user_id, action);
    if (action === 'delete' && existing) {
      await tx.character_ships.delete({ where: { id: existing.id } });
      return { success: true };
    }
    const shipId = body.ship_id;
    if (typeof shipId !== 'string' || !shipsData.ships.some(ship => ship.id === shipId)) {
      throw new MemberRequestError(400, 'Unknown ship');
    }
    const ownership = body.ownership_type ?? 'pledged';
    if (ownership !== 'pledged' && ownership !== 'in-game' && ownership !== 'loaner' && ownership !== 'subscriber') {
      throw new MemberRequestError(400, 'Invalid ship ownership type');
    }
    if (body.notes != null && (typeof body.notes !== 'string' || body.notes.length > 2000 || body.notes.includes('\0'))) {
      throw new MemberRequestError(400, 'Invalid ship notes');
    }
    const duplicate = await tx.character_ships.findUnique({ where: {
      character_id_ship_id_ownership_type: { character_id: character.id, ship_id: shipId, ownership_type: ownership },
    } });
    if (duplicate) throw new MemberRequestError(409, 'This ship and ownership type already exist for the character');
    const ship = await tx.character_ships.create({ data: {
      character_id: character.id, ship_id: shipId, ownership_type: ownership, notes: typeof body.notes === 'string' ? body.notes.trim() || null : null,
    } });
    return { ship };
  }, { timeout: 15000 });
}
