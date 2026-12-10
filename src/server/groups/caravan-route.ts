import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError, memberId, memberObject } from './member-request';
import {
  isGroupMember,
  isOfficer,
  mutateStandaloneCaravan,
  readStandaloneCaravans,
  validateCaravan,
  validateWaypoint,
} from './caravan-service';

const caravanStatuses = new Set(['planning', 'recruiting', 'ready', 'in_transit', 'completed', 'failed', 'cancelled']);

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
    if (error) throw new Error(`Failed to resolve linked caravan accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function groupSnapshot(groupId: string, userIds: string[]) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, userIds);
  if (!snapshot || !isGroupMember(snapshot.role)) throw new MemberRequestError(403, 'Forbidden');
  return snapshot;
}

async function findCaravan(groupId: string, caravanId: string) {
  const { data, error } = await getSupabaseAdmin().from('caravan_events')
    .select('*').eq('id', caravanId).eq('group_id', groupId).maybeSingle();
  if (error) throw new Error(`Failed to load caravan: ${error.message}`);
  if (!data) throw new MemberRequestError(404, 'Caravan not found');
  return data;
}

async function findManageableCaravan(groupId: string, caravanId: string, userIds: string[]) {
  const caravan = await findCaravan(groupId, caravanId);
  const snapshot = await groupSnapshot(groupId, userIds);
  if (!userIds.includes(caravan.created_by) && !isOfficer(snapshot.role)) {
    throw new MemberRequestError(403, 'Forbidden');
  }
  return caravan;
}

async function readLegacyCaravans(groupId: string, userIds: string[]) {
  await groupSnapshot(groupId, userIds);
  const { data, error } = await getSupabaseAdmin().from('caravan_events')
    .select(`
      *,
      caravan_escorts (
        *,
        members:character_id (name)
      ),
      caravan_waypoints (*)
    `)
    .eq('group_id', groupId)
    .order('departure_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw new Error(`Failed to load caravans: ${error.message}`);
  return {
    caravans: (data || []).map(({ caravan_escorts, caravan_waypoints, ...caravan }) => ({
      ...caravan,
      escorts: (caravan_escorts || []).map((escort: Record<string, unknown> & { members?: unknown }) => ({
        ...escort,
        character: escort.members,
      })),
      waypoints: [...(caravan_waypoints || [])].sort((a, b) =>
        a.order_index - b.order_index || a.id.localeCompare(b.id)),
    })),
  };
}

async function mutateLegacyCaravan(userIds: string[], input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const snapshot = await groupSnapshot(groupId, userIds);
  const supabase = getSupabaseAdmin();

  if (body.action === 'create_caravan') {
    const rawCaravan = memberObject(body.caravan);
    const caravanInput = { ...rawCaravan };
    delete caravanInput.escortRequirements;
    const changes = validateCaravan(caravanInput, false);
    const { data, error } = await supabase.from('caravan_events').insert({
      ...changes,
      group_id: groupId,
      created_by: snapshot.userId,
    }).select().single();
    if (error) throw new Error(`Failed to create caravan: ${error.message}`);
    return data;
  }

  if (body.action === 'update_caravan' || body.action === 'update_status' || body.action === 'cancel_caravan') {
    const caravanId = memberId(body.caravan_id);
    const caravan = await findManageableCaravan(groupId, caravanId, userIds);
    if (body.action === 'update_caravan') {
      const changes = validateCaravan(memberObject(body.changes), true);
      const { data, error } = await supabase.from('caravan_events')
        .update({ ...changes, updated_at: new Date().toISOString() })
        .eq('id', caravanId).eq('group_id', groupId).select().single();
      if (error) throw new Error(`Failed to update caravan: ${error.message}`);
      return data;
    }
    const status = body.action === 'cancel_caravan' ? 'cancelled' : body.status;
    if (typeof status !== 'string' || !caravanStatuses.has(status)) {
      throw new MemberRequestError(400, 'Invalid caravan status');
    }
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('caravan_events').update({
      status,
      updated_at: now,
      ...(status === 'completed' || status === 'failed' ? { completed_at: now } : {}),
    }).eq('id', caravan.id).eq('group_id', groupId).select().single();
    if (error) throw new Error(`Failed to update caravan status: ${error.message}`);
    return data;
  }

  if (body.action === 'sign_up_as_escort') {
    const caravanId = memberId(body.caravan_id);
    const characterId = memberId(body.character_id);
    await findCaravan(groupId, caravanId);
    const { data: character, error: characterError } = await supabase.from('members')
      .select('id, user_id').eq('id', characterId).eq('group_id', groupId).in('user_id', userIds).maybeSingle();
    if (characterError) throw new Error(`Failed to validate escort character: ${characterError.message}`);
    if (!character) throw new MemberRequestError(403, 'Character must belong to you in this group');
    if (body.role !== undefined
      && (typeof body.role !== 'string' || !body.role.trim() || body.role.trim().length > 50 || body.role.includes('\0'))) {
      throw new MemberRequestError(400, 'Invalid escort role');
    }
    const { data, error } = await supabase.from('caravan_escorts').insert({
      caravan_id: caravanId,
      character_id: characterId,
      user_id: character.user_id,
      role: typeof body.role === 'string' ? body.role.trim() : 'escort',
    }).select().single();
    if (error) throw new Error(`Failed to sign up as caravan escort: ${error.message}`);
    return data;
  }

  if (body.action === 'withdraw_escort') {
    const caravanId = memberId(body.caravan_id);
    const characterId = memberId(body.character_id);
    await findCaravan(groupId, caravanId);
    const { data: escort, error: escortError } = await supabase.from('caravan_escorts')
      .select('id, user_id').eq('caravan_id', caravanId).eq('character_id', characterId).maybeSingle();
    if (escortError) throw new Error(`Failed to load caravan escort: ${escortError.message}`);
    if (!escort) throw new MemberRequestError(404, 'Escort signup not found');
    if (!userIds.includes(escort.user_id) && !isOfficer(snapshot.role)) {
      throw new MemberRequestError(403, 'Forbidden');
    }
    const { error } = await supabase.from('caravan_escorts').delete().eq('id', escort.id);
    if (error) throw new Error(`Failed to withdraw caravan escort: ${error.message}`);
    return { success: true };
  }

  if (body.action === 'confirm_escort') {
    const escortId = memberId(body.escort_id);
    const { data: escort, error: escortError } = await supabase.from('caravan_escorts')
      .select('id, caravan_id, user_id').eq('id', escortId).maybeSingle();
    if (escortError) throw new Error(`Failed to load caravan escort: ${escortError.message}`);
    if (!escort) throw new MemberRequestError(404, 'Escort signup not found');
    await findCaravan(groupId, escort.caravan_id);
    if (!userIds.includes(escort.user_id)) throw new MemberRequestError(403, 'Forbidden');
    const { error } = await supabase.from('caravan_escorts').update({ confirmed: true }).eq('id', escort.id);
    if (error) throw new Error(`Failed to confirm caravan escort: ${error.message}`);
    return { success: true, caravan_id: escort.caravan_id };
  }

  if (body.action === 'add_waypoint') {
    const caravanId = memberId(body.caravan_id);
    const caravan = await findManageableCaravan(groupId, caravanId, userIds);
    const changes = validateWaypoint(memberObject(body.waypoint));
    const { data, error } = await supabase.from('caravan_waypoints')
      .insert({ ...changes, caravan_id: caravan.id }).select().single();
    if (error) throw new Error(`Failed to add caravan waypoint: ${error.message}`);
    return data;
  }

  if (body.action === 'remove_waypoint') {
    const waypointId = memberId(body.waypoint_id);
    const { data: waypoint, error: waypointError } = await supabase.from('caravan_waypoints')
      .select('id, caravan_id').eq('id', waypointId).maybeSingle();
    if (waypointError) throw new Error(`Failed to load caravan waypoint: ${waypointError.message}`);
    if (!waypoint) throw new MemberRequestError(404, 'Waypoint not found');
    await findManageableCaravan(groupId, waypoint.caravan_id, userIds);
    const { error } = await supabase.from('caravan_waypoints').delete().eq('id', waypointId);
    if (error) throw new Error(`Failed to remove caravan waypoint: ${error.message}`);
    return { success: true };
  }

  throw new MemberRequestError(400, 'Unsupported caravan action');
}

function failureResponse(error: unknown) {
  console.error('[caravan] Request failed:', error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Caravan request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneCaravanReadRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const rawGroupId = request.nextUrl.searchParams.get('group_id');
    if (!rawGroupId) throw new MemberRequestError(400, 'Missing group_id');
    const groupId = memberId(rawGroupId);
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneCaravans(user.id, groupId));
    }
    return NextResponse.json(await readLegacyCaravans(groupId, await getCandidateUserIds(user)));
  } catch (error) {
    return failureResponse(error);
  }
}

export async function standaloneCaravanMutationRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await mutateStandaloneCaravan(user.id, input));
    }
    return NextResponse.json(await mutateLegacyCaravan(await getCandidateUserIds(user), input));
  } catch (error) {
    return failureResponse(error);
  }
}
