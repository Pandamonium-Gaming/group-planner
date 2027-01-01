import type { Prisma, roster_status as PrismaRosterStatus, siege_role as PrismaSiegeRole } from '@prisma/client';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import type { RosterStatus, SiegeRole, SiegeType } from '@/lib/types';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

const siegeTypes = new Set<SiegeType>(['castle_attack', 'castle_defense', 'node_attack', 'node_defense']);
const siegeRoles = new Set<SiegeRole>(['frontline', 'ranged', 'healer', 'siege_operator', 'scout', 'reserve']);
const rosterStatuses = new Set<RosterStatus>(['signed_up', 'confirmed', 'checked_in', 'no_show']);
const eventFields = new Set([
  'title', 'description', 'siege_type', 'target_name', 'starts_at', 'declaration_ends_at',
  'max_participants', 'frontline_needed', 'ranged_needed', 'healer_needed',
  'siege_operator_needed', 'scout_needed', 'reserve_needed',
]);
const participantFields = new Set([
  'max_participants', 'frontline_needed', 'ranged_needed', 'healer_needed',
  'siege_operator_needed', 'scout_needed', 'reserve_needed',
]);

async function permissionsFor(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!snapshot || snapshot.role === 'pending') throw new MemberRequestError(403, 'Forbidden');
  return snapshot;
}

function validateDate(value: unknown, optional = false): Date | null {
  if (optional && (value === null || value === undefined || value === '')) return null;
  if (typeof value !== 'string' || !value.trim()) throw new MemberRequestError(400, 'Invalid siege date');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new MemberRequestError(400, 'Invalid siege date');
  return date;
}

export function validateEvent(input: Record<string, unknown>, partial: boolean) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !eventFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid siege fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'title' || key === 'target_name') {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, `Invalid siege ${key}`);
      }
      changes[key] = value.trim();
    } else if (key === 'description') {
      if (value !== null && (typeof value !== 'string' || value.length > 2000 || value.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid siege description');
      }
      changes.description = typeof value === 'string' ? value.trim() || null : null;
    } else if (key === 'siege_type') {
      if (typeof value !== 'string' || !siegeTypes.has(value as SiegeType)) {
        throw new MemberRequestError(400, 'Invalid siege type');
      }
      changes.siege_type = value;
    } else if (key === 'starts_at' || key === 'declaration_ends_at') {
      changes[key] = validateDate(value, key === 'declaration_ends_at');
    } else if (participantFields.has(key)) {
      if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 250)) {
        throw new MemberRequestError(400, 'Invalid siege participant requirement');
      }
      changes[key] = value;
    }
  }
  if (!partial && !['title', 'siege_type', 'target_name', 'starts_at'].every(key => key in changes)) {
    throw new MemberRequestError(400, 'Siege title, type, target and start time are required');
  }
  return changes;
}

async function findSiege(tx: Prisma.TransactionClient, groupId: string, siegeId: string) {
  const siege = await tx.siege_events.findFirst({ where: { id: siegeId, group_id: groupId } });
  if (!siege) throw new MemberRequestError(404, 'Siege not found');
  return siege;
}

export async function readStandaloneSieges(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  const database = getPrisma();
  return database.$transaction(async tx => {
    const snapshot = await permissionsFor(tx, userId, groupId);
    if (!snapshot.permissions.some(permission =>
      ['siege_view_rosters', 'siege_create_event', 'siege_edit_rosters'].includes(permission))) {
      throw new MemberRequestError(403, 'Forbidden');
    }
    return tx.siege_events.findMany({
      where: { group_id: groupId },
      include: {
        siege_roster: {
          include: {
            members: {
              select: {
                id: true, name: true, race: true, primary_archetype: true,
                secondary_archetype: true, level: true, is_main: true,
              },
            },
          },
        },
      },
      orderBy: [{ starts_at: 'asc' }, { id: 'asc' }],
    });
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneSiege(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const snapshot = await permissionsFor(tx, userId, groupId);
    const permissions = snapshot.permissions;

    if (body.action === 'create_siege') {
      if (!permissions.includes('siege_create_event')) throw new MemberRequestError(403, 'Forbidden');
      const changes = validateEvent(memberObject(body.siege), false);
      return tx.siege_events.create({
        data: { ...changes, group_id: groupId, created_by: userId } as Prisma.siege_eventsUncheckedCreateInput,
      });
    }

    if (body.action === 'sign_up') {
      const siegeId = memberId(body.siege_id);
      const characterId = memberId(body.character_id);
      const siege = await findSiege(tx, groupId, siegeId);
      if (siege.is_cancelled) throw new MemberRequestError(409, 'Siege is cancelled');
      if (typeof body.role !== 'string' || !siegeRoles.has(body.role as SiegeRole)) {
        throw new MemberRequestError(400, 'Invalid siege role');
      }
      if (body.note !== undefined && body.note !== null
        && (typeof body.note !== 'string' || body.note.length > 1000 || body.note.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid signup note');
      }
      const character = await tx.members.findFirst({
        where: { id: characterId, group_id: groupId, user_id: userId },
        select: { id: true },
      });
      if (!character) throw new MemberRequestError(404, 'Character not found for this user in the group');
      const existing = await tx.siege_roster.findUnique({
        where: { siege_id_character_id: { siege_id: siegeId, character_id: characterId } },
      });
      if (existing && existing.user_id !== userId) throw new MemberRequestError(403, 'Forbidden');
      return tx.siege_roster.upsert({
        where: { siege_id_character_id: { siege_id: siegeId, character_id: characterId } },
        create: {
          siege_id: siegeId, character_id: characterId, user_id: userId,
          role: body.role as PrismaSiegeRole,
          note: typeof body.note === 'string' ? body.note.trim() || null : null,
        },
        update: {
          user_id: userId, role: body.role as PrismaSiegeRole,
          note: typeof body.note === 'string' ? body.note.trim() || null : null,
        },
      });
    }

    if (body.action === 'withdraw') {
      const siegeId = memberId(body.siege_id);
      const characterId = memberId(body.character_id);
      const siege = await findSiege(tx, groupId, siegeId);
      const roster = await tx.siege_roster.findFirst({
        where: { siege_id: siege.id, character_id: characterId, user_id: userId },
      });
      if (!roster) throw new MemberRequestError(404, 'Siege signup not found');
      await tx.siege_roster.delete({ where: { id: roster.id } });
      return { success: true };
    }

    if (body.action === 'update_roster_status') {
      if (!permissions.includes('siege_edit_rosters')) throw new MemberRequestError(403, 'Forbidden');
      const rosterId = memberId(body.roster_id);
      if (typeof body.status !== 'string' || !rosterStatuses.has(body.status as RosterStatus)) {
        throw new MemberRequestError(400, 'Invalid roster status');
      }
      const roster = await tx.siege_roster.findFirst({
        where: { id: rosterId, siege_events: { group_id: groupId } },
      });
      if (!roster) throw new MemberRequestError(404, 'Siege signup not found');
      const now = new Date();
      return tx.siege_roster.update({
        where: { id: rosterId },
        data: {
          status: body.status as PrismaRosterStatus,
          ...(body.status === 'confirmed' ? { confirmed_at: now } : {}),
          ...(body.status === 'checked_in' ? { checked_in_at: now } : {}),
        },
      });
    }

    const siegeId = memberId(body.siege_id);
    const siege = await findSiege(tx, groupId, siegeId);
    if (siege.created_by !== userId && !permissions.includes('siege_edit_rosters')) {
      throw new MemberRequestError(403, 'Forbidden');
    }
    if (body.action === 'update_siege') {
      const changes = validateEvent(memberObject(body.changes), true);
      return tx.siege_events.update({ where: { id: siegeId }, data: { ...changes, updated_at: new Date() } });
    }
    if (body.action === 'cancel_siege') {
      return tx.siege_events.update({ where: { id: siegeId }, data: { is_cancelled: true, updated_at: new Date() } });
    }
    if (body.action === 'set_siege_result') {
      if (!['victory', 'defeat', 'draw'].includes(String(body.result))) {
        throw new MemberRequestError(400, 'Invalid siege result');
      }
      return tx.siege_events.update({
        where: { id: siegeId }, data: { result: String(body.result), updated_at: new Date() },
      });
    }
    throw new MemberRequestError(400, 'Unsupported siege action');
  });
}
