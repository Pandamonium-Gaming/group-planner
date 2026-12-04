import { Prisma } from '@prisma/client';
import type { GroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getRoleHierarchy } from '@/lib/permissions';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

const bankRoles = new Set(['member', 'officer', 'admin']);
const roleHierarchy = getRoleHierarchy();
const maxQuantity = 2_147_483_647;

export function bankGame(value: unknown): 'aoc' | 'wowforever' {
  if (value === undefined || value === null || value === 'aoc') return 'aoc';
  if (value === 'wowforever') return value;
  throw new MemberRequestError(400, 'Invalid guild bank game');
}

type BankPermission = 'guild_bank_deposit' | 'guild_bank_withdraw' | 'guild_bank_manage';

type BankRole = Exclude<GroupPermissionsSnapshot['role'], null>;

function isBankMember(role: GroupPermissionsSnapshot['role'] | undefined): role is BankRole {
  return role === 'admin' || role === 'officer' || role === 'member';
}

function requirePermission(permissions: string[], permission: BankPermission) {
  if (!permissions.includes(permission)) throw new MemberRequestError(403, 'Forbidden');
}

function validateQuantity(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maxQuantity) {
    throw new MemberRequestError(400, 'Quantity must be a positive whole number');
  }
  return value;
}

function validateNotes(value: unknown) {
  if (value !== undefined && value !== null
    && (typeof value !== 'string' || value.length > 1000 || value.includes('\0'))) {
    throw new MemberRequestError(400, 'Invalid transaction notes');
  }
  return typeof value === 'string' ? value.trim() || null : null;
}

function validateRole(value: unknown) {
  if (typeof value !== 'string' || !bankRoles.has(value)) {
    throw new MemberRequestError(400, 'Minimum role must be member, officer or admin');
  }
  return value;
}

function validateSettings(input: Record<string, unknown>) {
  const allowedFields = new Set(['name', 'description', 'deposit_min_role', 'withdraw_min_role']);
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !allowedFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid bank settings');
  }
  const changes: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'name') {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, 'Invalid bank name');
      }
      changes.name = value.trim();
    } else if (key === 'description') {
      if (value !== null && (typeof value !== 'string' || value.length > 2000 || value.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid bank description');
      }
      changes.description = typeof value === 'string' ? value.trim() || null : null;
    } else {
      changes[key] = validateRole(value);
    }
  }
  return changes;
}

function toSafeNumber(value: bigint | null | undefined, field: string) {
  const number = Number(value ?? 0);
  if (!Number.isSafeInteger(number)) throw new Error(`Guild bank ${field} exceeds the supported number range`);
  return number;
}

async function permissionsFor(
  tx: Parameters<typeof getGroupPermissionsSnapshot>[2],
  userId: string,
  groupId: string,
): Promise<Omit<GroupPermissionsSnapshot, 'role'> & { role: BankRole }> {
  const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!snapshot) throw new MemberRequestError(403, 'Forbidden');
  const role = snapshot.role;
  if (!isBankMember(role)) throw new MemberRequestError(403, 'Forbidden');
  return { ...snapshot, role };
}

async function findBank(tx: Prisma.TransactionClient, groupId: string, gameSlug: string) {
  return tx.guild_banks.findUnique({ where: { group_id_game_slug: { group_id: groupId, game_slug: gameSlug } } });
}

async function requireBank(tx: Prisma.TransactionClient, groupId: string, gameSlug: string) {
  const bank = await findBank(tx, groupId, gameSlug);
  if (!bank) throw new MemberRequestError(404, 'Guild bank not initialized');
  return bank;
}

function requireMinimumRole(role: BankRole, minimumRole: string | null, permission: BankPermission, permissions: string[]) {
  requirePermission(permissions, permission);
  const minimum = minimumRole && roleHierarchy[minimumRole as BankRole];
  if (typeof minimum !== 'number' || roleHierarchy[role] < minimum) {
    throw new MemberRequestError(403, 'Your group role is below the bank minimum');
  }
}

async function validateResource(tx: Prisma.TransactionClient, resourceId: string, gameSlug: string) {
  const resource = await tx.resource_catalog.findFirst({ where: { id: resourceId, game_slug: gameSlug }, select: { id: true } });
  if (!resource) throw new MemberRequestError(404, 'Resource not found');
}

async function recordResourceTransaction(
  tx: Prisma.TransactionClient,
  bank: { id: string; game_slug: string },
  userId: string,
  resourceId: string,
  quantity: number,
  notes: string | null,
  type: 'deposit' | 'withdrawal',
) {
  await validateResource(tx, resourceId, bank.game_slug);
  const inventory = await tx.bank_inventory.findUnique({
    where: { bank_id_resource_id: { bank_id: bank.id, resource_id: resourceId } },
  });

  if (type === 'deposit') {
    if ((inventory?.quantity ?? 0) + quantity > maxQuantity) {
      throw new MemberRequestError(400, 'Inventory quantity would exceed the supported limit');
    }
    await tx.bank_inventory.upsert({
      where: { bank_id_resource_id: { bank_id: bank.id, resource_id: resourceId } },
      create: { bank_id: bank.id, resource_id: resourceId, quantity },
      update: { quantity: { increment: quantity }, last_updated_at: new Date() },
    });
  } else {
    const available = (inventory?.quantity ?? 0) - (inventory?.reserved_quantity ?? 0);
    if (!inventory || available < quantity) throw new MemberRequestError(400, 'Insufficient resources');
    const updated = await tx.bank_inventory.updateMany({
      where: { id: inventory.id, quantity: { gte: quantity + (inventory.reserved_quantity ?? 0) } },
      data: { quantity: { decrement: quantity }, last_updated_at: new Date() },
    });
    if (updated.count !== 1) throw new MemberRequestError(400, 'Insufficient resources');
  }

  await tx.bank_transactions.create({ data: {
    bank_id: bank.id,
    resource_id: resourceId,
    transaction_type: type,
    quantity: type === 'deposit' ? quantity : -quantity,
    user_id: userId,
    notes,
  } });
}

export async function readStandaloneGuildBank(userId: string, groupIdInput: string, gameInput?: string | null) {
  const groupId = memberId(groupIdInput);
  const gameSlug = bankGame(gameInput);
  return getPrisma().$transaction(async tx => {
    const snapshot = await permissionsFor(tx, userId, groupId);
    const resourceCatalog = await tx.resource_catalog.findMany({
      where: { game_slug: gameSlug },
      orderBy: [{ category: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    });
    const bank = await findBank(tx, groupId, gameSlug);
    if (!bank) return { bank: null, inventory: [], transactions: [], requests: [], resourceCatalog };

    const inventoryRows = await tx.bank_inventory.findMany({
      where: { bank_id: bank.id, quantity: { gt: 0 } },
      include: { resource_catalog: true },
      orderBy: [{ last_updated_at: 'desc' }, { id: 'asc' }],
    });
    const transactions = snapshot.permissions.includes('guild_bank_view_history')
      ? await tx.bank_transactions.findMany({
        where: { bank_id: bank.id },
        include: { resource_catalog: true, users: { select: { display_name: true } }, members: { select: { name: true } } },
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        take: 50,
      })
      : [];
    const requests = await tx.resource_requests.findMany({
      where: {
        bank_id: bank.id,
        status: { in: ['pending', 'approved'] },
        ...(snapshot.role === 'admin' || snapshot.role === 'officer' ? {} : { requested_by: userId }),
      },
      include: {
        resource_catalog: true,
        users_resource_requests_requested_byTousers: { select: { display_name: true } },
        members: { select: { name: true } },
      },
      orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
    });

    return {
      bank: {
        ...bank,
        name: bank.name ?? 'Guild Bank',
        gold_balance: toSafeNumber(bank.gold_balance, 'gold balance'),
      },
      inventory: inventoryRows.map(({ resource_catalog, ...row }) => ({ ...row, resource: resource_catalog })),
      transactions: transactions.map(({ resource_catalog, users, members, gold_amount, ...row }) => ({
        ...row,
        gold_amount: toSafeNumber(gold_amount, 'transaction amount'),
        resource: resource_catalog,
        user: users,
        character: members,
      })),
      requests: requests.map(({ resource_catalog, users_resource_requests_requested_byTousers, members, ...row }) => ({
        ...row,
        resource: resource_catalog,
        requested_by_user: users_resource_requests_requested_byTousers,
        character: members,
      })),
      resourceCatalog,
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneGuildBank(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const gameSlug = bankGame(body.game_slug);
  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const snapshot = await permissionsFor(tx, userId, groupId);
    const action = body.action;

    if (action === 'initialize_bank') {
      requirePermission(snapshot.permissions, 'guild_bank_manage');
      const bank = await tx.guild_banks.upsert({
        where: { group_id_game_slug: { group_id: groupId, game_slug: gameSlug } },
        create: { group_id: groupId, game_slug: gameSlug },
        update: {},
      });
      return { bank: { ...bank, name: bank.name ?? 'Guild Bank', gold_balance: toSafeNumber(bank.gold_balance, 'gold balance') } };
    }

    const bank = await requireBank(tx, groupId, gameSlug);

    if (action === 'update_settings') {
      requirePermission(snapshot.permissions, 'guild_bank_manage');
      const settings = validateSettings(memberObject(body.settings));
      const updatedBank = await tx.guild_banks.update({
        where: { id: bank.id },
        data: { ...settings, updated_at: new Date() },
      });
      return { bank: { ...updatedBank, name: updatedBank.name ?? 'Guild Bank', gold_balance: toSafeNumber(updatedBank.gold_balance, 'gold balance') } };
    }

    if (action === 'deposit' || action === 'withdraw') {
      const operation = action === 'deposit' ? 'deposit' : 'withdraw';
      requireMinimumRole(
        snapshot.role,
        operation === 'deposit' ? bank.deposit_min_role : bank.withdraw_min_role,
        operation === 'deposit' ? 'guild_bank_deposit' : 'guild_bank_withdraw',
        snapshot.permissions,
      );
      const resourceId = memberId(body.resource_id);
      const quantity = validateQuantity(body.quantity);
      await recordResourceTransaction(tx, bank, userId, resourceId, quantity, validateNotes(body.notes), operation === 'deposit' ? 'deposit' : 'withdrawal');
      return { success: true };
    }

    if (action === 'adjust_gold') {
      if (typeof body.amount !== 'number' || !Number.isSafeInteger(body.amount) || body.amount === 0) {
        throw new MemberRequestError(400, 'Gold adjustment must be a non-zero whole number');
      }
      const operation = body.amount > 0 ? 'deposit' : 'withdraw';
      requireMinimumRole(
        snapshot.role,
        operation === 'deposit' ? bank.deposit_min_role : bank.withdraw_min_role,
        operation === 'deposit' ? 'guild_bank_deposit' : 'guild_bank_withdraw',
        snapshot.permissions,
      );
      const adjustment = BigInt(body.amount);
      const updated = await tx.$queryRaw<Array<{ gold_balance: bigint }>>(Prisma.sql`
        UPDATE public.guild_banks
        SET gold_balance = COALESCE(gold_balance, 0) + ${adjustment}, updated_at = now()
        WHERE id = ${bank.id} AND COALESCE(gold_balance, 0)::numeric + ${adjustment} BETWEEN 0 AND 9007199254740991
        RETURNING gold_balance
      `);
      if (updated.length !== 1) throw new MemberRequestError(400, 'Insufficient gold');
      await tx.bank_transactions.create({ data: {
        bank_id: bank.id,
        transaction_type: operation === 'deposit' ? 'deposit' : 'withdrawal',
        quantity: 0,
        gold_amount: adjustment,
        user_id: userId,
        notes: validateNotes(body.notes),
      } });
      return { success: true, gold_balance: toSafeNumber(updated[0].gold_balance, 'gold balance') };
    }

    if (action === 'create_request') {
      const resourceId = memberId(body.resource_id);
      const quantity = validateQuantity(body.quantity);
      await validateResource(tx, resourceId, gameSlug);
      let characterId: string | null = null;
      if (body.character_id !== undefined && body.character_id !== null) {
        characterId = memberId(body.character_id);
        const character = await tx.members.findFirst({
          where: { id: characterId, group_id: groupId, user_id: userId, game_slug: gameSlug },
          select: { id: true },
        });
        if (!character) throw new MemberRequestError(404, 'Character not found for this user in the group');
      }
      if (body.reason !== undefined && body.reason !== null
        && (typeof body.reason !== 'string' || body.reason.length > 1000 || body.reason.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid request reason');
      }
      const request = await tx.resource_requests.create({ data: {
        bank_id: bank.id,
        resource_id: resourceId,
        requested_by: userId,
        character_id: characterId,
        quantity,
        reason: typeof body.reason === 'string' ? body.reason.trim() || null : null,
      } });
      return { request };
    }

    if (action === 'approve_request' || action === 'deny_request') {
      requirePermission(snapshot.permissions, 'guild_bank_manage');
      const requestId = memberId(body.request_id);
      const updated = await tx.resource_requests.updateMany({
        where: { id: requestId, bank_id: bank.id, status: 'pending' },
        data: {
          status: action === 'approve_request' ? 'approved' : 'denied',
          reviewed_by: userId,
          reviewed_at: new Date(),
        },
      });
      if (updated.count !== 1) throw new MemberRequestError(404, 'Pending request not found');
      return { success: true };
    }

    if (action === 'fulfill_request') {
      requirePermission(snapshot.permissions, 'guild_bank_manage');
      requireMinimumRole(snapshot.role, bank.withdraw_min_role, 'guild_bank_withdraw', snapshot.permissions);
      const requestId = memberId(body.request_id);
      const request = await tx.resource_requests.findFirst({
        where: { id: requestId, bank_id: bank.id, status: 'approved' },
      });
      if (!request) throw new MemberRequestError(404, 'Approved request not found');
      await recordResourceTransaction(
        tx, bank, userId, request.resource_id, request.quantity,
        validateNotes(`Fulfilled request: ${request.reason || request.id}`), 'withdrawal',
      );
      const fulfilled = await tx.resource_requests.updateMany({
        where: { id: request.id, bank_id: bank.id, status: 'approved' },
        data: { status: 'fulfilled', fulfilled_at: new Date() },
      });
      if (fulfilled.count !== 1) throw new MemberRequestError(409, 'Request is no longer approved');
      return { success: true };
    }

    throw new MemberRequestError(400, 'Unsupported guild bank action');
  });
}
