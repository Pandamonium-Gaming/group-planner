import { Prisma, type item_rarity, type loot_system_type } from '@prisma/client';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import type { GroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

const systemTypes = new Set(['dkp', 'epgp', 'loot_council', 'roll', 'round_robin']);
const rarities = new Set(['common', 'uncommon', 'rare', 'heroic', 'epic', 'legendary']);
const maxInteger = 2_147_483_647;
type AuthorizedSnapshot = Omit<GroupPermissionsSnapshot, 'role'> & {
  role: Exclude<GroupPermissionsSnapshot['role'], null>;
};

const systemFields = new Set([
  'name', 'system_type', 'description', 'starting_points', 'decay_enabled',
  'decay_rate', 'decay_minimum', 'raid_attendance_points', 'siege_attendance_points', 'boss_kill_points',
]);
const lootFields = new Set([
  'item_name', 'item_rarity', 'item_slot', 'item_description', 'source_type',
  'source_name', 'siege_id', 'awarded_to', 'dkp_cost', 'notes',
]);

async function authorize(
  tx: Prisma.TransactionClient,
  userId: string,
  groupId: string,
  manage = false,
): Promise<AuthorizedSnapshot> {
  const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!snapshot || !['admin', 'officer', 'member'].includes(snapshot.role ?? '')) {
    throw new MemberRequestError(403, 'Forbidden');
  }
  if (manage && snapshot.role !== 'admin' && snapshot.role !== 'officer') {
    throw new MemberRequestError(403, 'Forbidden');
  }
  return { ...snapshot, role: snapshot.role as AuthorizedSnapshot['role'] };
}

export function validateText(value: unknown, field: string, maximum: number, required = false): string | null | undefined {
  if (value === undefined && !required) return undefined;
  if (value === null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw new MemberRequestError(400, `Invalid ${field}`);
  }
  return value.trim() || (required ? undefined : null);
}

export function validateNonnegativeInteger(value: unknown, field: string, required = false) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maxInteger) {
    throw new MemberRequestError(400, `Invalid ${field}`);
  }
  return value;
}

export function validateSystemData(input: Record<string, unknown>, partial: boolean) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !systemFields.has(key))) throw new MemberRequestError(400, 'Invalid loot system fields');
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'name') changes.name = validateText(value, 'loot system name', 100, true);
    else if (key === 'description') changes.description = validateText(value, 'loot system description', 2000);
    else if (key === 'system_type') {
      if (typeof value !== 'string' || !systemTypes.has(value)) throw new MemberRequestError(400, 'Invalid loot system type');
      changes.system_type = value as loot_system_type;
    } else if (key === 'decay_enabled') {
      if (typeof value !== 'boolean') throw new MemberRequestError(400, 'Invalid decay flag');
      changes.decay_enabled = value;
    } else if (key === 'decay_rate') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 999.99) {
        throw new MemberRequestError(400, 'Invalid decay rate');
      }
      changes.decay_rate = value;
    } else {
      changes[key] = validateNonnegativeInteger(value, key, !partial);
    }
  }
  if (!partial && (!('name' in changes) || !('system_type' in changes))) {
    throw new MemberRequestError(400, 'Loot system name and type are required');
  }
  return changes;
}

export function validateLootData(input: Record<string, unknown>) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !lootFields.has(key))) throw new MemberRequestError(400, 'Invalid loot fields');
  if (typeof input.item_rarity !== 'string' || !rarities.has(input.item_rarity)) {
    throw new MemberRequestError(400, 'Invalid item rarity');
  }
  const itemName = validateText(input.item_name, 'item name', 200, true);
  const itemSlot = validateText(input.item_slot, 'item slot', 50);
  const itemDescription = validateText(input.item_description, 'item description', 2000);
  const sourceType = validateText(input.source_type, 'source type', 50);
  const sourceName = validateText(input.source_name, 'source name', 100);
  const notes = validateText(input.notes, 'loot notes', 2000);
  const dkpCost = input.dkp_cost === undefined ? 0 : validateNonnegativeInteger(input.dkp_cost, 'DKP cost', true);
  const siegeId = input.siege_id === undefined || input.siege_id === null ? null : memberId(input.siege_id);
  const awardedTo = input.awarded_to === undefined || input.awarded_to === null ? null : memberId(input.awarded_to);
  return {
    item_name: itemName!,
    item_rarity: input.item_rarity as item_rarity,
    item_slot: itemSlot,
    item_description: itemDescription,
    source_type: sourceType,
    source_name: sourceName,
    notes,
    dkp_cost: dkpCost!,
    siege_id: siegeId,
    awarded_to: awardedTo,
  };
}

async function activeSystem(tx: Prisma.TransactionClient, groupId: string) {
  const system = await tx.loot_systems.findFirst({ where: { group_id: groupId, is_active: true } });
  if (!system) throw new MemberRequestError(404, 'No active loot system configured');
  return system;
}

async function characterInGroup(
  tx: Prisma.TransactionClient,
  groupId: string,
  characterId: string,
) {
  const character = await tx.members.findFirst({
    where: { id: characterId, group_id: groupId },
    select: { id: true },
  });
  if (!character) throw new MemberRequestError(404, 'Character not found in this group');
  return character;
}

async function validateSiege(
  tx: Prisma.TransactionClient,
  groupId: string,
  siegeId: string | null,
) {
  if (!siegeId) return;
  const siege = await tx.siege_events.findFirst({ where: { id: siegeId, group_id: groupId }, select: { id: true } });
  if (!siege) throw new MemberRequestError(404, 'Siege event not found in this group');
}

async function adjustPoints(
  tx: Prisma.TransactionClient,
  userId: string,
  system: { id: string; starting_points: number | null },
  groupId: string,
  characterId: string,
  amount: number,
  reason: string,
  mode: 'award' | 'deduct',
  lootId?: string,
) {
  await characterInGroup(tx, groupId, characterId);
  const current = await tx.dkp_points.findUnique({
    where: { loot_system_id_character_id: { loot_system_id: system.id, character_id: characterId } },
  });
  const currentPoints = current?.current_points ?? 0;
  const earnedTotal = current?.earned_total ?? 0;
  const spentTotal = current?.spent_total ?? 0;
  const actualAmount = mode === 'deduct' ? amount : amount;

  if (mode === 'deduct' && currentPoints < amount) throw new MemberRequestError(400, 'Insufficient DKP points');
  const startingBalance = current ? currentPoints : system.starting_points ?? 0;
  if ((mode === 'award' && (startingBalance + amount > maxInteger || earnedTotal + amount > maxInteger))
    || (mode === 'deduct' && spentTotal + amount > maxInteger)) {
    throw new MemberRequestError(400, 'DKP balance would exceed the supported limit');
  }

  const now = new Date();
  const points = await tx.dkp_points.upsert({
    where: { loot_system_id_character_id: { loot_system_id: system.id, character_id: characterId } },
    create: {
      loot_system_id: system.id,
      character_id: characterId,
      current_points: mode === 'award' ? (system.starting_points ?? 0) + amount : 0,
      earned_total: mode === 'award' ? amount : 0,
      spent_total: 0,
      ...(mode === 'award' ? { last_earned_at: now } : {}),
    },
    update: mode === 'award'
      ? { current_points: { increment: amount }, earned_total: { increment: amount }, last_earned_at: now, updated_at: now }
      : { current_points: { decrement: amount }, spent_total: { increment: amount }, last_spent_at: now, updated_at: now },
  });
  await tx.dkp_transactions.create({ data: {
    dkp_points_id: points.id,
    amount: mode === 'award' ? actualAmount : -actualAmount,
    reason,
    loot_id: lootId,
    created_by: userId,
  } });
  return points;
}

function mapCharacter(character: {
  id: string; name: string; race: string | null; primary_archetype: string | null;
  level: number | null; is_main: boolean | null;
}, groupId: string) {
  return {
    ...character,
    professions: [],
    group_id: groupId,
    user_id: null,
    secondary_archetype: null,
    created_at: '',
  };
}

export async function readStandaloneLoot(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  return getPrisma().$transaction(async tx => {
    await authorize(tx, userId, groupId);
    const system = await tx.loot_systems.findFirst({ where: { group_id: groupId, is_active: true } });
    if (!system) return { lootSystem: null, leaderboard: [], lootHistory: [] };
    const points = await tx.dkp_points.findMany({
      where: { loot_system_id: system.id },
      include: { members: { select: { id: true, name: true, race: true, primary_archetype: true, level: true, is_main: true } } },
      orderBy: [{ current_points: 'desc' }, { character_id: 'asc' }],
    });
    const history = await tx.loot_history.findMany({
      where: { loot_system_id: system.id },
      include: { members: { select: { id: true, name: true } }, users: { select: { display_name: true } } },
      orderBy: [{ dropped_at: 'desc' }, { id: 'asc' }],
      take: 50,
    });
    return {
      lootSystem: { ...system, system_type: system.system_type ?? 'dkp', decay_rate: Number(system.decay_rate ?? 0) },
      leaderboard: points.map((point, index) => ({
        ...point,
        current_points: point.current_points ?? 0,
        earned_total: point.earned_total ?? 0,
        spent_total: point.spent_total ?? 0,
        priority_ratio: Number(point.priority_ratio ?? 1),
        created_at: point.created_at?.toISOString() ?? '',
        updated_at: point.updated_at?.toISOString() ?? '',
        last_earned_at: point.last_earned_at?.toISOString(),
        last_spent_at: point.last_spent_at?.toISOString(),
        last_decay_at: point.last_decay_at?.toISOString(),
        character: mapCharacter(point.members, groupId),
        rank: index + 1,
        members: undefined,
      })),
      lootHistory: history.map(({ members, users, item_rarity, ...item }) => ({
        ...item,
        item_rarity: item_rarity ?? 'rare',
        dkp_cost: item.dkp_cost ?? 0,
        votes_for: item.votes_for ?? 0,
        votes_against: item.votes_against ?? 0,
        dropped_at: item.dropped_at?.toISOString() ?? '',
        distributed_at: item.distributed_at?.toISOString(),
        awarded_to_character: members ? { ...members, professions: [] } : undefined,
        awarded_by_user: users ?? undefined,
      })),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneLoot(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    await authorize(tx, userId, groupId, true);

    if (body.action === 'create_system') {
      const data = validateSystemData(memberObject(body.system), false);
      const existing = await tx.loot_systems.findFirst({ where: { group_id: groupId, is_active: true } });
      if (existing) throw new MemberRequestError(409, 'An active loot system already exists');
      const system = await tx.loot_systems.create({
        data: { group_id: groupId, ...data, is_active: true } as Prisma.loot_systemsUncheckedCreateInput,
      });
      return { lootSystem: { ...system, system_type: system.system_type ?? 'dkp', decay_rate: Number(system.decay_rate ?? 0) } };
    }

    const system = await activeSystem(tx, groupId);

    if (body.action === 'update_system') {
      const data = validateSystemData(memberObject(body.changes), true);
      const updated = await tx.loot_systems.update({
        where: { id: system.id },
        data: { ...data, updated_at: new Date() } as Prisma.loot_systemsUpdateInput,
      });
      return { lootSystem: { ...updated, system_type: updated.system_type ?? 'dkp', decay_rate: Number(updated.decay_rate ?? 0) } };
    }

    if (body.action === 'award_points' || body.action === 'deduct_points') {
      const data = memberObject(body.adjustment);
      const characterId = memberId(data.character_id);
      const amount = validateNonnegativeInteger(data.amount, 'DKP amount', true);
      if (!amount || amount < 1) throw new MemberRequestError(400, 'DKP amount must be positive');
      const reason = validateText(data.reason, 'DKP reason', 200, true);
      await adjustPoints(
        tx, userId, system, groupId, characterId, amount, reason!,
        body.action === 'award_points' ? 'award' : 'deduct',
      );
      return { success: true };
    }

    if (body.action === 'award_bulk_points') {
      if (!Array.isArray(body.character_ids) || !body.character_ids.length || body.character_ids.length > 200
        || body.character_ids.some(id => typeof id !== 'string')) {
        throw new MemberRequestError(400, 'Select between 1 and 200 characters');
      }
      const characterIds = body.character_ids.map(memberId);
      if (new Set(characterIds).size !== characterIds.length) throw new MemberRequestError(400, 'Duplicate characters are not allowed');
      const amount = validateNonnegativeInteger(body.amount, 'DKP amount', true);
      if (!amount || amount < 1) throw new MemberRequestError(400, 'DKP amount must be positive');
      const reason = validateText(body.reason, 'DKP reason', 200, true);
      for (const characterId of characterIds) {
        await adjustPoints(tx, userId, system, groupId, characterId, amount, reason!, 'award');
      }
      return { success: true };
    }

    if (body.action === 'record_loot') {
      const data = validateLootData(memberObject(body.loot));
      await validateSiege(tx, groupId, data.siege_id);
      if (data.awarded_to) await characterInGroup(tx, groupId, data.awarded_to);
      const loot = await tx.loot_history.create({ data: {
        loot_system_id: system.id,
        item_name: data.item_name,
        item_rarity: data.item_rarity,
        item_slot: data.item_slot,
        item_description: data.item_description,
        source_type: data.source_type,
        source_name: data.source_name,
        siege_id: data.siege_id,
        awarded_to: data.awarded_to,
        awarded_by: userId,
        dkp_cost: data.dkp_cost,
        notes: data.notes,
        distributed_at: data.awarded_to ? new Date() : null,
      } });
      if (data.awarded_to && data.dkp_cost > 0) {
        await adjustPoints(
          tx, userId, system, groupId, data.awarded_to, data.dkp_cost,
          `Loot: ${data.item_name}`, 'deduct', loot.id,
        );
      }
      return { loot };
    }

    if (body.action === 'distribute_loot') {
      const lootId = memberId(body.loot_id);
      if (typeof body.character_id !== 'string') throw new MemberRequestError(400, 'Invalid character ID');
      const characterId = body.character_id ? memberId(body.character_id) : null;
      const dkpCost = validateNonnegativeInteger(body.dkp_cost, 'DKP cost', true)!;
      const loot = await tx.loot_history.findFirst({
        where: { id: lootId, loot_system_id: system.id, distributed_at: null },
      });
      if (!loot) throw new MemberRequestError(404, 'Pending loot not found');
      if (characterId) await characterInGroup(tx, groupId, characterId);
      const updated = await tx.loot_history.updateMany({
        where: { id: lootId, loot_system_id: system.id, distributed_at: null },
        data: {
          awarded_to: characterId,
          awarded_by: userId,
          dkp_cost: dkpCost,
          distributed_at: new Date(),
        },
      });
      if (updated.count !== 1) throw new MemberRequestError(409, 'Loot has already been distributed');
      if (characterId && dkpCost > 0) {
        await adjustPoints(tx, userId, system, groupId, characterId, dkpCost, `Loot: ${loot.item_name}`, 'deduct', loot.id);
      }
      return { success: true };
    }

    throw new MemberRequestError(400, 'Unsupported loot action');
  });
}
