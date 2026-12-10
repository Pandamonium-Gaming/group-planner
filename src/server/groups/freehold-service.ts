import type {
  Prisma,
  freehold_building_type as PrismaFreeholdBuildingType,
  freehold_size as PrismaFreeholdSize,
} from '@prisma/client';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import type { FreeholdBuildingType, FreeholdSize } from '@/lib/types';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

const freeholdSizes = new Set<FreeholdSize>(['small', 'medium', 'large']);
const buildingTypes = new Set<FreeholdBuildingType>([
  'smelter', 'lumbermill', 'tannery', 'loom', 'farm', 'stable', 'forge', 'workshop',
  'clothier', 'jeweler', 'alchemist_lab', 'kitchen', 'warehouse', 'tavern', 'inn', 'house',
]);
const freeholdFields = new Set([
  'name', 'node_name', 'region', 'coordinates', 'size', 'is_public', 'description', 'owner_character_id',
]);
const buildingFields = new Set([
  'building_type', 'building_name', 'tier', 'profession_id', 'is_guild_accessible', 'usage_fee',
]);

async function groupPermissions(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  return getGroupPermissionsSnapshot(groupId, [userId], tx);
}

export function canViewAll(role: string | null | undefined) {
  return role === 'admin' || role === 'officer' || role === 'member';
}

export function validateFreehold(input: Record<string, unknown>, partial: boolean) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !freeholdFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid freehold fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'name') {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, 'Invalid freehold name');
      }
      changes.name = value.trim();
    } else if (['node_name', 'region', 'coordinates', 'description'].includes(key)) {
      const max = key === 'description' ? 2000 : key === 'coordinates' ? 50 : 100;
      if (value !== null && (typeof value !== 'string' || value.length > max || value.includes('\0'))) {
        throw new MemberRequestError(400, `Invalid freehold ${key}`);
      }
      changes[key] = typeof value === 'string' ? value.trim() || null : null;
    } else if (key === 'size') {
      if (typeof value !== 'string' || !freeholdSizes.has(value as FreeholdSize)) {
        throw new MemberRequestError(400, 'Invalid freehold size');
      }
      changes.size = value;
    } else if (key === 'is_public') {
      if (typeof value !== 'boolean') throw new MemberRequestError(400, 'Invalid public access flag');
      changes.is_public = value;
    } else if (key === 'owner_character_id') {
      changes.owner_character_id = value === null || value === '' ? null : memberId(value);
    }
  }
  if (!partial && !('name' in changes)) throw new MemberRequestError(400, 'Freehold name is required');
  return changes;
}

export function validateBuilding(input: Record<string, unknown>, partial: boolean) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !buildingFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid freehold building fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'building_type') {
      if (typeof value !== 'string' || !buildingTypes.has(value as FreeholdBuildingType)) {
        throw new MemberRequestError(400, 'Invalid building type');
      }
      changes.building_type = value;
    } else if (key === 'building_name' || key === 'profession_id') {
      const max = key === 'building_name' ? 100 : 50;
      if (value !== null && (typeof value !== 'string' || value.length > max || value.includes('\0'))) {
        throw new MemberRequestError(400, `Invalid building ${key}`);
      }
      changes[key] = typeof value === 'string' ? value.trim() || null : null;
    } else if (key === 'tier') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 3) {
        throw new MemberRequestError(400, 'Building tier must be between 1 and 3');
      }
      changes.tier = value;
    } else if (key === 'usage_fee') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000_000) {
        throw new MemberRequestError(400, 'Invalid building usage fee');
      }
      changes.usage_fee = value;
    } else if (key === 'is_guild_accessible') {
      if (typeof value !== 'boolean') throw new MemberRequestError(400, 'Invalid building access flag');
      changes.is_guild_accessible = value;
    }
  }
  if (!partial && !('building_type' in changes)) throw new MemberRequestError(400, 'Building type is required');
  return changes;
}

async function findManageableFreehold(tx: Prisma.TransactionClient, groupId: string, userId: string, freeholdId: string) {
  const freehold = await tx.freeholds.findFirst({ where: { id: freeholdId, group_id: groupId } });
  if (!freehold) throw new MemberRequestError(404, 'Freehold not found');
  const snapshot = await groupPermissions(tx, userId, groupId);
  if (freehold.owner_id !== userId && snapshot?.role !== 'admin' && snapshot?.role !== 'officer') {
    throw new MemberRequestError(403, 'Forbidden');
  }
  return freehold;
}

export async function readStandaloneFreeholds(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  const database = getPrisma();
  return database.$transaction(async tx => {
    const snapshot = await groupPermissions(tx, userId, groupId);
    const allVisible = canViewAll(snapshot?.role);
    const freeholds = await tx.freeholds.findMany({
      where: { group_id: groupId, ...(!allVisible ? { owner_id: userId } : {}) },
      include: {
        freehold_buildings: true,
        users: { select: { display_name: true } },
        members: { select: { name: true } },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const mapped = freeholds.map(({ freehold_buildings, users, members, ...freehold }) => ({
      ...freehold,
      buildings: freehold_buildings,
      owner: users,
      owner_character: members,
    }));
    return {
      freeholds: mapped,
      myFreeholdId: freeholds.find(freehold => freehold.owner_id === userId)?.id ?? null,
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneFreehold(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, userId);

    if (body.action === 'create_freehold') {
      const snapshot = await groupPermissions(tx, userId, groupId);
      if (!snapshot || snapshot.role === 'pending') throw new MemberRequestError(403, 'Forbidden');
      const changes = validateFreehold(memberObject(body.freehold), false);
      if (changes.owner_character_id) {
        const character = await tx.members.findFirst({
          where: { id: changes.owner_character_id as string, group_id: groupId, user_id: userId },
          select: { id: true },
        });
        if (!character) throw new MemberRequestError(400, 'Owner character must belong to you in this group');
      }
      return tx.freeholds.create({
        data: {
          ...changes, group_id: groupId, owner_id: userId,
        } as Prisma.freeholdsUncheckedCreateInput,
      });
    }

    if (body.action === 'update_freehold' || body.action === 'delete_freehold') {
      const freeholdId = memberId(body.freehold_id);
      const freehold = await findManageableFreehold(tx, groupId, userId, freeholdId);
      if (body.action === 'delete_freehold') {
        await tx.freeholds.delete({ where: { id: freehold.id } });
        return { success: true };
      }
      const changes = validateFreehold(memberObject(body.changes), true);
      if ('owner_character_id' in changes && changes.owner_character_id) {
        const character = await tx.members.findFirst({
          where: { id: changes.owner_character_id as string, group_id: groupId, user_id: freehold.owner_id },
          select: { id: true },
        });
        if (!character) throw new MemberRequestError(400, 'Owner character must belong to the freehold owner in this group');
      }
      return tx.freeholds.update({
        where: { id: freehold.id }, data: { ...changes, updated_at: new Date() },
      });
    }

    if (body.action === 'add_building' || body.action === 'update_building' || body.action === 'remove_building') {
      const buildingId = body.action === 'add_building' ? null : memberId(body.building_id);
      const freeholdId = body.action === 'add_building' ? memberId(body.freehold_id) : null;
      const freehold = freeholdId
        ? await findManageableFreehold(tx, groupId, userId, freeholdId)
        : await tx.freeholds.findFirst({
          where: { group_id: groupId, freehold_buildings: { some: { id: buildingId! } } },
        });
      if (!freehold) throw new MemberRequestError(404, 'Freehold building not found');
      await findManageableFreehold(tx, groupId, userId, freehold.id);
      if (body.action === 'remove_building') {
        await tx.freehold_buildings.delete({ where: { id: buildingId! } });
        return { success: true };
      }
      if (body.action === 'add_building') {
        const changes = validateBuilding(memberObject(body.building), false);
        return tx.freehold_buildings.create({
          data: { ...changes, freehold_id: freehold.id } as Prisma.freehold_buildingsUncheckedCreateInput,
        });
      }
      const changes = validateBuilding(memberObject(body.changes), true);
      return tx.freehold_buildings.update({ where: { id: buildingId! }, data: changes });
    }

    throw new MemberRequestError(400, 'Unsupported freehold action');
  });
}
