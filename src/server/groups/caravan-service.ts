import type {
  Prisma,
  caravan_status as PrismaCaravanStatus,
  caravan_type as PrismaCaravanType,
} from '@prisma/client';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import type { CaravanStatus, CaravanType } from '@/lib/types';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

const caravanTypes = new Set<CaravanType>(['personal', 'guild', 'trade_route', 'escort']);
const caravanStatuses = new Set<CaravanStatus>([
  'planning', 'recruiting', 'ready', 'in_transit', 'completed', 'failed', 'cancelled',
]);
const caravanFields = new Set([
  'title', 'description', 'caravan_type', 'origin_node', 'destination_node', 'departure_at',
  'estimated_arrival_at', 'cargo_description', 'cargo_value', 'min_escorts', 'max_escorts',
  'escort_reward_gold', 'escort_reward_dkp',
]);
const waypointFields = new Set([
  'order_index', 'location_name', 'notes', 'is_danger_zone', 'estimated_time_minutes',
]);

async function groupPermissions(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  return getGroupPermissionsSnapshot(groupId, [userId], tx);
}

export function isGroupMember(role: string | null | undefined) {
  return role === 'admin' || role === 'officer' || role === 'member';
}

export function isOfficer(role: string | null | undefined) {
  return role === 'admin' || role === 'officer';
}

function validateDate(value: unknown, field: string, nullable: boolean) {
  if (nullable && (value === null || value === '')) return null;
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) {
    throw new MemberRequestError(400, `Invalid caravan ${field}`);
  }
  return new Date(value);
}

export function validateCaravan(input: Record<string, unknown>, partial: boolean) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !caravanFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid caravan fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'title' || key === 'origin_node' || key === 'destination_node') {
      const max = key === 'title' ? 200 : 100;
      if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, `Invalid caravan ${key}`);
      }
      changes[key] = value.trim();
    } else if (key === 'description' || key === 'cargo_description') {
      const max = key === 'description' ? 5000 : 2000;
      if (value !== null && (typeof value !== 'string' || value.length > max || value.includes('\0'))) {
        throw new MemberRequestError(400, `Invalid caravan ${key}`);
      }
      changes[key] = typeof value === 'string' ? value.trim() || null : null;
    } else if (key === 'caravan_type') {
      if (typeof value !== 'string' || !caravanTypes.has(value as CaravanType)) {
        throw new MemberRequestError(400, 'Invalid caravan type');
      }
      changes.caravan_type = value as PrismaCaravanType;
    } else if (key === 'departure_at' || key === 'estimated_arrival_at') {
      changes[key] = validateDate(value, key, key === 'estimated_arrival_at');
    } else if (['cargo_value', 'min_escorts', 'max_escorts', 'escort_reward_gold', 'escort_reward_dkp'].includes(key)) {
      if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000_000)) {
        throw new MemberRequestError(400, `Invalid caravan ${key}`);
      }
      changes[key] = value;
    }
  }
  if (!partial) {
    for (const required of ['title', 'caravan_type', 'origin_node', 'destination_node', 'departure_at']) {
      if (!(required in changes)) throw new MemberRequestError(400, `Caravan ${required} is required`);
    }
  }
  return changes;
}

export function validateWaypoint(input: Record<string, unknown>) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !waypointFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid caravan waypoint fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'location_name') {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, 'Invalid waypoint location');
      }
      changes.location_name = value.trim();
    } else if (key === 'notes') {
      if (value !== null && (typeof value !== 'string' || value.length > 2000 || value.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid waypoint notes');
      }
      changes.notes = typeof value === 'string' ? value.trim() || null : null;
    } else if (key === 'order_index' || key === 'estimated_time_minutes') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000) {
        throw new MemberRequestError(400, `Invalid waypoint ${key}`);
      }
      changes[key] = value;
    } else if (key === 'is_danger_zone') {
      if (typeof value !== 'boolean') throw new MemberRequestError(400, 'Invalid waypoint danger-zone flag');
      changes.is_danger_zone = value;
    }
  }
  if (!('order_index' in changes) || !('location_name' in changes)) {
    throw new MemberRequestError(400, 'Waypoint order and location are required');
  }
  return changes;
}

async function findCaravan(tx: Prisma.TransactionClient, groupId: string, caravanId: string) {
  const caravan = await tx.caravan_events.findFirst({ where: { id: caravanId, group_id: groupId } });
  if (!caravan) throw new MemberRequestError(404, 'Caravan not found');
  return caravan;
}

async function findManageableCaravan(
  tx: Prisma.TransactionClient,
  userId: string,
  groupId: string,
  caravanId: string,
) {
  const caravan = await findCaravan(tx, groupId, caravanId);
  const snapshot = await groupPermissions(tx, userId, groupId);
  if (caravan.created_by !== userId && !isOfficer(snapshot?.role)) {
    throw new MemberRequestError(403, 'Forbidden');
  }
  return caravan;
}

export async function readStandaloneCaravans(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  return getPrisma().$transaction(async tx => {
    const snapshot = await groupPermissions(tx, userId, groupId);
    if (!isGroupMember(snapshot?.role)) throw new MemberRequestError(403, 'Forbidden');
    const rows = await tx.caravan_events.findMany({
      where: { group_id: groupId },
      include: {
        caravan_escorts: { include: { members: { select: { name: true } } } },
        caravan_waypoints: true,
      },
      orderBy: [{ departure_at: 'asc' }, { id: 'asc' }],
    });
    return {
      caravans: rows.map(({ caravan_escorts, caravan_waypoints, ...caravan }) => ({
        ...caravan,
        escorts: caravan_escorts.map(({ members, ...escort }) => ({
          ...escort,
          character: members,
        })),
        waypoints: caravan_waypoints.sort((a, b) => a.order_index - b.order_index || a.id.localeCompare(b.id)),
      })),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneCaravan(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, userId);

    if (body.action === 'create_caravan') {
      const snapshot = await groupPermissions(tx, userId, groupId);
      if (!isGroupMember(snapshot?.role)) throw new MemberRequestError(403, 'Forbidden');
      const rawCaravan = memberObject(body.caravan);
      const caravanInput = { ...rawCaravan };
      delete caravanInput.escortRequirements;
      const changes = validateCaravan(caravanInput, false);
      return tx.caravan_events.create({
        data: {
          ...changes,
          group_id: groupId,
          created_by: userId,
        } as Prisma.caravan_eventsUncheckedCreateInput,
      });
    }

    if (body.action === 'update_caravan' || body.action === 'update_status' || body.action === 'cancel_caravan') {
      const caravanId = memberId(body.caravan_id);
      const caravan = await findManageableCaravan(tx, userId, groupId, caravanId);
      if (body.action === 'update_caravan') {
        const changes = validateCaravan(memberObject(body.changes), true);
        return tx.caravan_events.update({
          where: { id: caravan.id },
          data: { ...changes, updated_at: new Date() } as Prisma.caravan_eventsUpdateInput,
        });
      }
      const status = body.action === 'cancel_caravan' ? 'cancelled' : body.status;
      if (typeof status !== 'string' || !caravanStatuses.has(status as CaravanStatus)) {
        throw new MemberRequestError(400, 'Invalid caravan status');
      }
      const now = new Date();
      return tx.caravan_events.update({
        where: { id: caravan.id },
        data: {
          status: status as PrismaCaravanStatus,
          updated_at: now,
          ...(status === 'completed' || status === 'failed' ? { completed_at: now } : {}),
        },
      });
    }

    if (body.action === 'sign_up_as_escort') {
      const caravanId = memberId(body.caravan_id);
      const characterId = memberId(body.character_id);
      const caravan = await findCaravan(tx, groupId, caravanId);
      const character = await tx.members.findFirst({
        where: { id: characterId, group_id: groupId, user_id: userId },
        select: { id: true },
      });
      if (!character) throw new MemberRequestError(403, 'Character must belong to you in this group');
      if (body.role !== undefined
        && (typeof body.role !== 'string' || !body.role.trim() || body.role.trim().length > 50 || body.role.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid escort role');
      }
      return tx.caravan_escorts.create({
        data: {
          caravan_id: caravan.id,
          character_id: character.id,
          user_id: userId,
          role: typeof body.role === 'string' ? body.role.trim() : 'escort',
        },
      });
    }

    if (body.action === 'withdraw_escort') {
      const caravanId = memberId(body.caravan_id);
      const characterId = memberId(body.character_id);
      const caravan = await findCaravan(tx, groupId, caravanId);
      const escort = await tx.caravan_escorts.findUnique({
        where: { caravan_id_character_id: { caravan_id: caravan.id, character_id: characterId } },
      });
      if (!escort) throw new MemberRequestError(404, 'Escort signup not found');
      const snapshot = await groupPermissions(tx, userId, groupId);
      if (escort.user_id !== userId && !isOfficer(snapshot?.role)) {
        throw new MemberRequestError(403, 'Forbidden');
      }
      await tx.caravan_escorts.delete({ where: { id: escort.id } });
      return { success: true };
    }

    if (body.action === 'confirm_escort') {
      const escortId = memberId(body.escort_id);
      const escort = await tx.caravan_escorts.findUnique({ where: { id: escortId } });
      if (!escort) throw new MemberRequestError(404, 'Escort signup not found');
      const caravan = await findCaravan(tx, groupId, escort.caravan_id);
      if (escort.user_id !== userId) throw new MemberRequestError(403, 'Forbidden');
      await tx.caravan_escorts.update({ where: { id: escort.id }, data: { confirmed: true } });
      return { success: true, caravan_id: caravan.id };
    }

    if (body.action === 'add_waypoint') {
      const caravan = await findManageableCaravan(tx, userId, groupId, memberId(body.caravan_id));
      const changes = validateWaypoint(memberObject(body.waypoint));
      return tx.caravan_waypoints.create({
        data: { ...changes, caravan_id: caravan.id } as Prisma.caravan_waypointsUncheckedCreateInput,
      });
    }

    if (body.action === 'remove_waypoint') {
      const waypointId = memberId(body.waypoint_id);
      const waypoint = await tx.caravan_waypoints.findUnique({ where: { id: waypointId } });
      if (!waypoint) throw new MemberRequestError(404, 'Waypoint not found');
      await findManageableCaravan(tx, userId, groupId, waypoint.caravan_id);
      await tx.caravan_waypoints.delete({ where: { id: waypoint.id } });
      return { success: true };
    }

    throw new MemberRequestError(400, 'Unsupported caravan action');
  });
}
