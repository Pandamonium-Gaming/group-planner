import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError, memberId, memberObject } from './member-request';
import {
  mutateStandaloneLoot,
  readStandaloneLoot,
  validateLootData,
  validateNonnegativeInteger,
  validateSystemData,
  validateText,
} from './loot-service';

type RequestUser = NonNullable<Awaited<ReturnType<typeof getRequestUser>>>;
type LootRole = 'admin' | 'officer' | 'member';
const lootRoles = new Set<LootRole>(['admin', 'officer', 'member']);
const maxInteger = 2_147_483_647;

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
    if (error) throw new Error(`Failed to resolve linked loot accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function authorize(groupId: string, userIds: string[], manage = false) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, userIds);
  if (!snapshot || !lootRoles.has(snapshot.role as LootRole)) throw new MemberRequestError(403, 'Forbidden');
  if (manage && snapshot.role !== 'admin' && snapshot.role !== 'officer') {
    throw new MemberRequestError(403, 'Forbidden');
  }
  return { ...snapshot, role: snapshot.role as LootRole };
}

function normalizeSystem(system: Record<string, unknown>) {
  return { ...system, system_type: system.system_type ?? 'dkp', decay_rate: Number(system.decay_rate ?? 0) };
}

async function readLegacyLoot(groupId: string, userIds: string[]) {
  await authorize(groupId, userIds);
  const supabase = getSupabaseAdmin();
  const { data: system, error: systemError } = await supabase.from('loot_systems')
    .select('*').eq('group_id', groupId).eq('is_active', true).maybeSingle();
  if (systemError) throw new Error(`Failed to load loot system: ${systemError.message}`);
  if (!system) return { lootSystem: null, leaderboard: [], lootHistory: [] };

  const [pointsResult, historyResult] = await Promise.all([
    supabase.from('dkp_points')
      .select('*, members(id, name, race, primary_archetype, level, is_main)')
      .eq('loot_system_id', system.id)
      .order('current_points', { ascending: false }).order('character_id', { ascending: true }),
    supabase.from('loot_history')
      .select('*, members:awarded_to(id, name), users:awarded_by(display_name)')
      .eq('loot_system_id', system.id)
      .order('dropped_at', { ascending: false }).order('id', { ascending: true }).limit(50),
  ]);
  if (pointsResult.error) throw new Error(`Failed to load DKP leaderboard: ${pointsResult.error.message}`);
  if (historyResult.error) throw new Error(`Failed to load loot history: ${historyResult.error.message}`);

  return {
    lootSystem: normalizeSystem(system),
    leaderboard: (pointsResult.data || []).map(({ members, ...point }, index) => ({
      ...point,
      current_points: point.current_points ?? 0,
      earned_total: point.earned_total ?? 0,
      spent_total: point.spent_total ?? 0,
      priority_ratio: Number(point.priority_ratio ?? 1),
      character: members ? {
        ...members, professions: [], group_id: groupId, user_id: null,
        secondary_archetype: null, created_at: '',
      } : undefined,
      rank: index + 1,
    })),
    lootHistory: (historyResult.data || []).map(({ members, users, ...item }) => ({
      ...item,
      item_rarity: item.item_rarity ?? 'rare',
      dkp_cost: item.dkp_cost ?? 0,
      votes_for: item.votes_for ?? 0,
      votes_against: item.votes_against ?? 0,
      awarded_to_character: members ? { ...members, professions: [] } : undefined,
      awarded_by_user: users ?? undefined,
    })),
  };
}

async function mutateLegacyLoot(userIds: string[], input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const snapshot = await authorize(groupId, userIds, true);
  const supabase = getSupabaseAdmin();

  if (body.action === 'create_system') {
    const data = validateSystemData(memberObject(body.system), false);
    const { data: existing, error: lookupError } = await supabase.from('loot_systems')
      .select('id').eq('group_id', groupId).eq('is_active', true).maybeSingle();
    if (lookupError) throw new Error(`Failed to check active loot system: ${lookupError.message}`);
    if (existing) throw new MemberRequestError(409, 'An active loot system already exists');
    const { data: system, error } = await supabase.from('loot_systems')
      .insert({ ...data, group_id: groupId, is_active: true }).select().single();
    if (error) throw new Error(`Failed to create loot system: ${error.message}`);
    return { lootSystem: normalizeSystem(system) };
  }

  const { data: system, error: systemError } = await supabase.from('loot_systems')
    .select('*').eq('group_id', groupId).eq('is_active', true).maybeSingle();
  if (systemError) throw new Error(`Failed to load loot system: ${systemError.message}`);
  if (!system) throw new MemberRequestError(404, 'No active loot system configured');

  if (body.action === 'update_system') {
    const changes = validateSystemData(memberObject(body.changes), true);
    const { data, error } = await supabase.from('loot_systems')
      .update({ ...changes, updated_at: new Date().toISOString() }).eq('id', system.id).select().single();
    if (error) throw new Error(`Failed to update loot system: ${error.message}`);
    return { lootSystem: normalizeSystem(data) };
  }

  const validateCharacter = async (characterId: string) => {
    const { data, error } = await supabase.from('members').select('id')
      .eq('id', characterId).eq('clan_id', groupId).maybeSingle();
    if (error) throw new Error(`Failed to validate character: ${error.message}`);
    if (!data) throw new MemberRequestError(404, 'Character not found in this group');
  };

  const adjustPoints = async (
    characterId: string,
    amount: number,
    reason: string,
    mode: 'award' | 'deduct',
    lootId?: string,
  ) => {
    await validateCharacter(characterId);
    const { data: current, error: currentError } = await supabase.from('dkp_points')
      .select('id, current_points, earned_total, spent_total')
      .eq('loot_system_id', system.id).eq('character_id', characterId).maybeSingle();
    if (currentError) throw new Error(`Failed to load DKP balance: ${currentError.message}`);
    const currentPoints = current?.current_points ?? 0;
    const earnedTotal = current?.earned_total ?? 0;
    const spentTotal = current?.spent_total ?? 0;
    if (mode === 'deduct' && currentPoints < amount) throw new MemberRequestError(400, 'Insufficient DKP points');
    const balance = current ? currentPoints : system.starting_points ?? 0;
    if ((mode === 'award' && (balance + amount > maxInteger || earnedTotal + amount > maxInteger))
      || (mode === 'deduct' && spentTotal + amount > maxInteger)) {
      throw new MemberRequestError(400, 'DKP balance would exceed the supported limit');
    }

    const now = new Date().toISOString();
    const updates = mode === 'award'
      ? {
        current_points: balance + amount, earned_total: earnedTotal + amount,
        last_earned_at: now, updated_at: now,
      }
      : {
        current_points: currentPoints - amount, spent_total: spentTotal + amount,
        last_spent_at: now, updated_at: now,
      };
    const { data: points, error: pointsError } = current
      ? await supabase.from('dkp_points').update(updates).eq('id', current.id).select('id').single()
      : await supabase.from('dkp_points').insert({
        loot_system_id: system.id, character_id: characterId,
        current_points: mode === 'award' ? (system.starting_points ?? 0) + amount : 0,
        earned_total: mode === 'award' ? amount : 0,
        spent_total: 0,
        ...(mode === 'award' ? { last_earned_at: now } : { last_spent_at: now }),
      }).select('id').single();
    if (pointsError) throw new Error(`Failed to update DKP balance: ${pointsError.message}`);
    const { error: transactionError } = await supabase.from('dkp_transactions').insert({
      dkp_points_id: points.id, amount: mode === 'award' ? amount : -amount,
      reason, loot_id: lootId ?? null, created_by: snapshot.userId,
    });
    if (transactionError) throw new Error(`Failed to record DKP transaction: ${transactionError.message}`);
  };

  if (body.action === 'award_points' || body.action === 'deduct_points') {
    const adjustment = memberObject(body.adjustment);
    const characterId = memberId(adjustment.character_id);
    const amount = validateNonnegativeInteger(adjustment.amount, 'DKP amount', true);
    if (!amount || amount < 1) throw new MemberRequestError(400, 'DKP amount must be positive');
    const reason = validateText(adjustment.reason, 'DKP reason', 200, true);
    await adjustPoints(characterId, amount, reason!, body.action === 'award_points' ? 'award' : 'deduct');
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
    for (const characterId of characterIds) await adjustPoints(characterId, amount, reason!, 'award');
    return { success: true };
  }

  if (body.action === 'record_loot') {
    const data = validateLootData(memberObject(body.loot));
    if (data.siege_id) {
      const { data: siege, error } = await supabase.from('siege_events').select('id')
        .eq('id', data.siege_id).eq('group_id', groupId).maybeSingle();
      if (error) throw new Error(`Failed to validate siege event: ${error.message}`);
      if (!siege) throw new MemberRequestError(404, 'Siege event not found in this group');
    }
    if (data.awarded_to) await validateCharacter(data.awarded_to);
    const now = new Date().toISOString();
    const { data: loot, error } = await supabase.from('loot_history').insert({
      loot_system_id: system.id, ...data, awarded_by: snapshot.userId,
      distributed_at: data.awarded_to ? now : null,
    }).select().single();
    if (error) throw new Error(`Failed to record loot: ${error.message}`);
    if (data.awarded_to && data.dkp_cost > 0) {
      await adjustPoints(data.awarded_to, data.dkp_cost, `Loot: ${data.item_name}`, 'deduct', loot.id);
    }
    return { loot };
  }

  if (body.action === 'distribute_loot') {
    const lootId = memberId(body.loot_id);
    if (typeof body.character_id !== 'string') throw new MemberRequestError(400, 'Invalid character ID');
    const characterId = body.character_id ? memberId(body.character_id) : null;
    const dkpCost = validateNonnegativeInteger(body.dkp_cost, 'DKP cost', true)!;
    const { data: loot, error: lootError } = await supabase.from('loot_history').select('id, item_name')
      .eq('id', lootId).eq('loot_system_id', system.id).is('distributed_at', null).maybeSingle();
    if (lootError) throw new Error(`Failed to load pending loot: ${lootError.message}`);
    if (!loot) throw new MemberRequestError(404, 'Pending loot not found');
    if (characterId) await validateCharacter(characterId);
    const { data, error } = await supabase.from('loot_history').update({
      awarded_to: characterId, awarded_by: snapshot.userId,
      dkp_cost: dkpCost, distributed_at: new Date().toISOString(),
    }).eq('id', lootId).is('distributed_at', null).select('id').maybeSingle();
    if (error) throw new Error(`Failed to distribute loot: ${error.message}`);
    if (!data) throw new MemberRequestError(409, 'Loot has already been distributed');
    if (characterId && dkpCost > 0) {
      await adjustPoints(characterId, dkpCost, `Loot: ${loot.item_name}`, 'deduct', loot.id);
    }
    return { success: true };
  }

  throw new MemberRequestError(400, 'Unsupported loot action');
}

function failureResponse(error: unknown) {
  console.error('[loot] Request failed:', error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Loot request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneLootReadRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const groupId = request.nextUrl.searchParams.get('group_id');
    if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneLoot(user.id, groupId));
    }
    return NextResponse.json(await readLegacyLoot(memberId(groupId), await candidateUserIds(user)));
  } catch (error) {
    return failureResponse(error);
  }
}

export async function standaloneLootMutationRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await mutateStandaloneLoot(user.id, input));
    }
    return NextResponse.json(await mutateLegacyLoot(await candidateUserIds(user), input));
  } catch (error) {
    return failureResponse(error);
  }
}
