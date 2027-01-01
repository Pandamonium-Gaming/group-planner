import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { getRoleHierarchy } from '@/lib/permissions';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError } from './member-request';
import { bankGame, mutateStandaloneGuildBank, readStandaloneGuildBank } from './guild-bank-service';

type RequestUser = NonNullable<Awaited<ReturnType<typeof getRequestUser>>>;
type BankRole = 'admin' | 'officer' | 'member';
const bankRoles = new Set<BankRole>(['admin', 'officer', 'member']);
const roleHierarchy = getRoleHierarchy();
const maxQuantity = 2_147_483_647;

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key);
}

async function candidateUserIds(user: RequestUser): Promise<string[]> {
  const ids = new Set([user.id]);
  if (getDataBackend() === 'supabase' && user.discordId) {
    const { data, error } = await getSupabaseAdmin().from('users').select('id').eq('discord_id', user.discordId);
    if (error) throw new Error(`Failed to resolve linked guild bank accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function bankSnapshot(groupId: string, userIds: string[]) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, userIds);
  if (!snapshot || !bankRoles.has(snapshot.role as BankRole)) throw new MemberRequestError(403, 'Forbidden');
  return { ...snapshot, role: snapshot.role as BankRole };
}

function requireBankPermission(snapshot: Awaited<ReturnType<typeof bankSnapshot>>, permission: string) {
  if (!snapshot.permissions.includes(permission)) throw new MemberRequestError(403, 'Forbidden');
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

function validateSettings(input: Record<string, unknown>) {
  const allowed = new Set(['name', 'description', 'deposit_min_role', 'withdraw_min_role']);
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !allowed.has(key))) throw new MemberRequestError(400, 'Invalid bank settings');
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
      if (typeof value !== 'string' || !bankRoles.has(value as BankRole)) {
        throw new MemberRequestError(400, 'Minimum role must be member, officer or admin');
      }
      changes[key] = value;
    }
  }
  return changes;
}

async function readLegacyGuildBank(groupId: string, userIds: string[], gameSlug: string) {
  const snapshot = await bankSnapshot(groupId, userIds);
  const supabase = getSupabaseAdmin();
  const [{ data: resourceCatalog, error: catalogError }, { data: bank, error: bankError }] = await Promise.all([
    supabase.from('resource_catalog').select('*').eq('game_slug', gameSlug)
      .order('category', { ascending: true }).order('name', { ascending: true }).order('id', { ascending: true }),
    supabase.from('guild_banks').select('*').eq('group_id', groupId).eq('game_slug', gameSlug).maybeSingle(),
  ]);
  if (catalogError) throw new Error(`Failed to load resource catalog: ${catalogError.message}`);
  if (bankError) throw new Error(`Failed to load guild bank: ${bankError.message}`);
  if (!bank) return { bank: null, inventory: [], transactions: [], requests: [], resourceCatalog: resourceCatalog || [] };

  const [inventoryResult, transactionsResult, requestsResult] = await Promise.all([
    supabase.from('bank_inventory').select('*, resource_catalog(*)')
      .eq('bank_id', bank.id).gt('quantity', 0)
      .order('last_updated_at', { ascending: false }).order('id', { ascending: true }),
    snapshot.permissions.includes('guild_bank_view_history')
      ? supabase.from('bank_transactions')
        .select('*, resource_catalog(*), users:user_id(display_name), members:character_id(name)')
        .eq('bank_id', bank.id).order('created_at', { ascending: false }).order('id', { ascending: true }).limit(50)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('resource_requests')
      .select('*, resource_catalog(*), users:requested_by(display_name), members:character_id(name)')
      .eq('bank_id', bank.id).in('status', ['pending', 'approved'])
      .order('created_at', { ascending: false }).order('id', { ascending: true }),
  ]);
  if (inventoryResult.error) throw new Error(`Failed to load guild bank inventory: ${inventoryResult.error.message}`);
  if (transactionsResult.error) throw new Error(`Failed to load guild bank transactions: ${transactionsResult.error.message}`);
  if (requestsResult.error) throw new Error(`Failed to load guild bank requests: ${requestsResult.error.message}`);

  const requests = (requestsResult.data || []).filter((row) =>
    snapshot.role === 'admin' || snapshot.role === 'officer' || userIds.includes(row.requested_by));
  return {
    bank: { ...bank, name: bank.name ?? 'Guild Bank', gold_balance: Number(bank.gold_balance ?? 0) },
    inventory: (inventoryResult.data || []).map(({ resource_catalog, ...row }) => ({ ...row, resource: resource_catalog })),
    transactions: (transactionsResult.data || []).map(({ resource_catalog, users, members, ...row }) => ({
      ...row, gold_amount: Number(row.gold_amount ?? 0), resource: resource_catalog, user: users, character: members,
    })),
    requests: requests.map(({ resource_catalog, users, members, ...row }) => ({
      ...row, resource: resource_catalog, requested_by_user: users, character: members,
    })),
    resourceCatalog: resourceCatalog || [],
  };
}

async function mutateLegacyGuildBank(userIds: string[], input: unknown) {
  const body = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : null;
  if (!body) throw new MemberRequestError(400, 'Expected an object');
  const groupId = typeof body.group_id === 'string' ? body.group_id : '';
  const gameSlug = bankGame(body.game_slug);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId)) {
    throw new MemberRequestError(400, 'Expected a UUID');
  }
  const snapshot = await bankSnapshot(groupId, userIds);
  const supabase = getSupabaseAdmin();
  const { data: bank, error: bankError } = await supabase.from('guild_banks').select('*')
    .eq('group_id', groupId).eq('game_slug', gameSlug).maybeSingle();
  if (bankError) throw new Error(`Failed to load guild bank: ${bankError.message}`);

  if (body.action === 'initialize_bank') {
    requireBankPermission(snapshot, 'guild_bank_manage');
    if (bank) return { bank: { ...bank, name: bank.name ?? 'Guild Bank', gold_balance: Number(bank.gold_balance ?? 0) } };
    const { data, error } = await supabase.from('guild_banks').insert({ group_id: groupId, game_slug: gameSlug }).select().single();
    if (error) throw new Error(`Failed to initialize guild bank: ${error.message}`);
    return { bank: { ...data, name: data.name ?? 'Guild Bank', gold_balance: Number(data.gold_balance ?? 0) } };
  }
  if (!bank) throw new MemberRequestError(404, 'Guild bank not initialized');

  const requireMinimumRole = (operation: 'deposit' | 'withdraw') => {
    const permission = operation === 'deposit' ? 'guild_bank_deposit' : 'guild_bank_withdraw';
    requireBankPermission(snapshot, permission);
    const minimumRole = operation === 'deposit' ? bank.deposit_min_role : bank.withdraw_min_role;
    if (typeof minimumRole !== 'string' || !(minimumRole in roleHierarchy)
      || roleHierarchy[snapshot.role] < roleHierarchy[minimumRole as BankRole]) {
      throw new MemberRequestError(403, 'Your group role is below the bank minimum');
    }
  };
  const transact = async (action: string, resourceId: string | null, quantity: number | null,
    amount: number | null, notes: string | null, requestId: string | null) => {
    const { data, error } = await supabase.rpc('server_apply_bank_transaction', {
      p_bank_id: bank.id, p_actor_id: snapshot.userId, p_action: action,
      p_resource_id: resourceId, p_quantity: quantity, p_amount: amount, p_notes: notes, p_request_id: requestId,
    });
    if (error) {
      if (error.code === '42501') throw new MemberRequestError(403, 'Forbidden');
      if (error.code === 'P0002') throw new MemberRequestError(404, 'Bank resource or request not found');
      if (error.code === '22023' || error.code === '22003') throw new MemberRequestError(400, error.message);
      throw new Error(`Guild bank transaction failed: ${error.message}`);
    }
    if (!data || typeof data !== 'object' || data.success !== true) throw new Error('Invalid bank transaction result');
    return data;
  };

  if (body.action === 'update_settings') {
    requireBankPermission(snapshot, 'guild_bank_manage');
    const changes = validateSettings(body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
      ? body.settings as Record<string, unknown> : {});
    const { error } = await supabase.from('guild_banks').update({ ...changes, updated_at: new Date().toISOString() })
      .eq('id', bank.id).eq('group_id', groupId);
    if (error) throw new Error(`Failed to update guild bank settings: ${error.message}`);
    return { success: true };
  }

  if (body.action === 'deposit' || body.action === 'withdraw') {
    const operation = body.action;
    requireMinimumRole(operation);
    const resourceId = typeof body.resource_id === 'string' ? body.resource_id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resourceId)) {
      throw new MemberRequestError(400, 'Expected a UUID');
    }
    return transact(operation, resourceId, validateQuantity(body.quantity), null, validateNotes(body.notes), null);
  }

  if (body.action === 'adjust_gold') {
    if (typeof body.amount !== 'number' || !Number.isSafeInteger(body.amount) || body.amount === 0) {
      throw new MemberRequestError(400, 'Gold adjustment must be a non-zero whole number');
    }
    const operation = body.amount > 0 ? 'deposit' : 'withdraw';
    requireMinimumRole(operation);
    return transact('adjust_gold', null, null, body.amount, validateNotes(body.notes), null);
  }

  if (body.action === 'create_request') {
    const resourceId = typeof body.resource_id === 'string' ? body.resource_id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resourceId)) {
      throw new MemberRequestError(400, 'Expected a UUID');
    }
    const quantity = validateQuantity(body.quantity);
    const characterId = body.character_id == null ? null : body.character_id;
    if (characterId !== null && (typeof characterId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(characterId))) {
      throw new MemberRequestError(400, 'Expected a UUID');
    }
    if (characterId) {
      const { data: character, error } = await supabase.from('members').select('id')
        .eq('id', characterId).eq('group_id', groupId).eq('game_slug', gameSlug).in('user_id', userIds).maybeSingle();
      if (error) throw new Error(`Failed to validate request character: ${error.message}`);
      if (!character) throw new MemberRequestError(404, 'Character not found for this user in the group');
    }
    if (body.reason != null && (typeof body.reason !== 'string' || body.reason.length > 1000 || body.reason.includes('\0'))) {
      throw new MemberRequestError(400, 'Invalid request reason');
    }
    const { data: resource, error: resourceError } = await supabase.from('resource_catalog').select('id')
      .eq('id', resourceId).eq('game_slug', gameSlug).maybeSingle();
    if (resourceError) throw new Error(`Failed to validate request resource: ${resourceError.message}`);
    if (!resource) throw new MemberRequestError(404, 'Resource not found');
    const { data, error } = await supabase.from('resource_requests').insert({
      bank_id: bank.id, resource_id: resourceId, requested_by: snapshot.userId,
      character_id: characterId, quantity, reason: typeof body.reason === 'string' ? body.reason.trim() || null : null,
    }).select().single();
    if (error) throw new Error(`Failed to create resource request: ${error.message}`);
    return { request: data };
  }

  if (body.action === 'approve_request' || body.action === 'deny_request') {
    requireBankPermission(snapshot, 'guild_bank_manage');
    const requestId = typeof body.request_id === 'string' ? body.request_id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new MemberRequestError(400, 'Expected a UUID');
    }
    const { data, error } = await supabase.from('resource_requests').update({
      status: body.action === 'approve_request' ? 'approved' : 'denied',
      reviewed_by: snapshot.userId, reviewed_at: new Date().toISOString(),
    }).eq('id', requestId).eq('bank_id', bank.id).eq('status', 'pending').select('id').maybeSingle();
    if (error) throw new Error(`Failed to review resource request: ${error.message}`);
    if (!data) throw new MemberRequestError(404, 'Pending request not found');
    return { success: true };
  }

  if (body.action === 'fulfill_request') {
    requireBankPermission(snapshot, 'guild_bank_manage');
    requireMinimumRole('withdraw');
    const requestId = typeof body.request_id === 'string' ? body.request_id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
      throw new MemberRequestError(400, 'Expected a UUID');
    }
    return transact('fulfill_request', null, null, null, null, requestId);
  }

  throw new MemberRequestError(400, 'Unsupported guild bank action');
}

function failureResponse(error: unknown) {
  console.error('[guild-bank] Request failed:', error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Guild bank request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneGuildBankReadRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const groupId = request.nextUrl.searchParams.get('group_id');
    if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
    const gameSlug = bankGame(request.nextUrl.searchParams.get('game_slug'));
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneGuildBank(user.id, groupId, gameSlug));
    }
    return NextResponse.json(await readLegacyGuildBank(groupId, await candidateUserIds(user), gameSlug));
  } catch (error) {
    return failureResponse(error);
  }
}

export async function standaloneGuildBankMutationRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await mutateStandaloneGuildBank(user.id, input));
    }
    return NextResponse.json(await mutateLegacyGuildBank(await candidateUserIds(user), input));
  } catch (error) {
    return failureResponse(error);
  }
}
