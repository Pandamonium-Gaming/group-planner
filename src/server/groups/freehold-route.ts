import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError, memberId, memberObject } from './member-request';
import {
  canViewAll,
  mutateStandaloneFreehold,
  readStandaloneFreeholds,
  validateBuilding,
  validateFreehold,
} from './freehold-service';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key);
}

async function getCandidateUserIds(user: NonNullable<Awaited<ReturnType<typeof getRequestUser>>>) {
  const ids = new Set([user.id]);
  if (user.discordId) {
    const { data, error } = await getSupabaseAdmin().from('users').select('id').eq('discord_id', user.discordId);
    if (error) throw new Error(`Failed to resolve linked freehold accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function groupSnapshot(groupId: string, userIds: string[]) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, userIds);
  if (!snapshot || snapshot.role === 'pending') throw new MemberRequestError(403, 'Forbidden');
  return snapshot;
}

async function findManageableFreehold(groupId: string, freeholdId: string, userIds: string[]) {
  const { data: freehold, error } = await getSupabaseAdmin().from('freeholds')
    .select('id, group_id, owner_id')
    .eq('id', freeholdId)
    .eq('group_id', groupId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load freehold: ${error.message}`);
  if (!freehold) throw new MemberRequestError(404, 'Freehold not found');
  const snapshot = await groupSnapshot(groupId, userIds);
  if (!userIds.includes(freehold.owner_id) && snapshot.role !== 'admin' && snapshot.role !== 'officer') {
    throw new MemberRequestError(403, 'Forbidden');
  }
  return freehold;
}

async function readLegacyFreeholds(groupId: string, userIds: string[]) {
  const snapshot = await groupSnapshot(groupId, userIds);
  let query = getSupabaseAdmin().from('freeholds')
    .select(`
      *,
      freehold_buildings (*),
      users:owner_id (display_name),
      members:owner_character_id (name)
    `)
    .eq('group_id', groupId)
    .order('name', { ascending: true })
    .order('id', { ascending: true });
  if (!canViewAll(snapshot.role)) query = query.in('owner_id', userIds);
  const { data, error } = await query;
  if (error) throw new Error(`Failed to load freeholds: ${error.message}`);
  const rows = data || [];
  return {
    freeholds: rows.map(({ freehold_buildings, users, members, ...freehold }) => ({
      ...freehold,
      buildings: freehold_buildings || [],
      owner: users,
      owner_character: members,
    })),
    myFreeholdId: rows.find(freehold => userIds.includes(freehold.owner_id))?.id ?? null,
  };
}

async function mutateLegacyFreehold(userIds: string[], input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const supabase = getSupabaseAdmin();

  if (body.action === 'create_freehold') {
    const snapshot = await groupSnapshot(groupId, userIds);
    const changes = validateFreehold(memberObject(body.freehold), false);
    if (changes.owner_character_id) {
      const { data: character, error } = await supabase.from('members').select('id')
        .eq('id', changes.owner_character_id).eq('group_id', groupId).in('user_id', userIds).maybeSingle();
      if (error) throw new Error(`Failed to validate freehold owner character: ${error.message}`);
      if (!character) throw new MemberRequestError(400, 'Owner character must belong to you in this group');
    }
    const { data, error } = await supabase.from('freeholds').insert({
      ...changes,
      group_id: groupId,
      owner_id: snapshot.userId,
    }).select().single();
    if (error) throw new Error(`Failed to create freehold: ${error.message}`);
    return data;
  }

  if (body.action === 'update_freehold' || body.action === 'delete_freehold') {
    const freeholdId = memberId(body.freehold_id);
    const freehold = await findManageableFreehold(groupId, freeholdId, userIds);
    if (body.action === 'delete_freehold') {
      const { error } = await supabase.from('freeholds').delete().eq('id', freeholdId).eq('group_id', groupId);
      if (error) throw new Error(`Failed to delete freehold: ${error.message}`);
      return { success: true };
    }
    const changes = validateFreehold(memberObject(body.changes), true);
    if ('owner_character_id' in changes && changes.owner_character_id) {
      const { data: character, error } = await supabase.from('members').select('id')
        .eq('id', changes.owner_character_id).eq('group_id', groupId).eq('user_id', freehold.owner_id).maybeSingle();
      if (error) throw new Error(`Failed to validate freehold owner character: ${error.message}`);
      if (!character) throw new MemberRequestError(400, 'Owner character must belong to the freehold owner in this group');
    }
    const { data, error } = await supabase.from('freeholds')
      .update({ ...changes, updated_at: new Date().toISOString() })
      .eq('id', freeholdId).eq('group_id', groupId).select().single();
    if (error) throw new Error(`Failed to update freehold: ${error.message}`);
    return data;
  }

  if (body.action === 'add_building' || body.action === 'update_building' || body.action === 'remove_building') {
    let freeholdId: string;
    let buildingId: string | null = null;
    if (body.action === 'add_building') {
      freeholdId = memberId(body.freehold_id);
    } else {
      buildingId = memberId(body.building_id);
      const { data: building, error } = await supabase.from('freehold_buildings')
        .select('id, freehold_id').eq('id', buildingId).maybeSingle();
      if (error) throw new Error(`Failed to load freehold building: ${error.message}`);
      if (!building) throw new MemberRequestError(404, 'Freehold building not found');
      freeholdId = building.freehold_id;
    }
    const freehold = await findManageableFreehold(groupId, freeholdId, userIds);
    if (body.action === 'remove_building') {
      const { error } = await supabase.from('freehold_buildings').delete()
        .eq('id', buildingId).eq('freehold_id', freehold.id);
      if (error) throw new Error(`Failed to remove freehold building: ${error.message}`);
      return { success: true };
    }
    if (body.action === 'add_building') {
      const changes = validateBuilding(memberObject(body.building), false);
      const { data, error } = await supabase.from('freehold_buildings')
        .insert({ ...changes, freehold_id: freehold.id }).select().single();
      if (error) throw new Error(`Failed to add freehold building: ${error.message}`);
      return data;
    }
    const changes = validateBuilding(memberObject(body.changes), true);
    const { data, error } = await supabase.from('freehold_buildings')
      .update(changes).eq('id', buildingId).eq('freehold_id', freehold.id).select().single();
    if (error) throw new Error(`Failed to update freehold building: ${error.message}`);
    return data;
  }

  throw new MemberRequestError(400, 'Unsupported freehold action');
}

function failureResponse(error: unknown) {
  console.error('[freeholds] Request failed:', error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Freehold request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneFreeholdReadRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const rawGroupId = request.nextUrl.searchParams.get('group_id');
    if (!rawGroupId) throw new MemberRequestError(400, 'Missing group_id');
    const groupId = memberId(rawGroupId);
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneFreeholds(user.id, groupId));
    }
    return NextResponse.json(await readLegacyFreeholds(groupId, await getCandidateUserIds(user)));
  } catch (error) {
    return failureResponse(error);
  }
}

export async function standaloneFreeholdMutationRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await mutateStandaloneFreehold(user.id, input));
    }
    return NextResponse.json(await mutateLegacyFreehold(await getCandidateUserIds(user), input));
  } catch (error) {
    return failureResponse(error);
  }
}
