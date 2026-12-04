import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError, memberId, memberObject } from './member-request';
import { mutateStandaloneSiege, readStandaloneSieges, validateEvent } from './siege-service';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key);
}

async function getCandidateUserIds(user: NonNullable<Awaited<ReturnType<typeof getRequestUser>>>) {
  const ids = new Set([user.id]);
  if (user.discordId) {
    const { data, error } = await getSupabaseAdmin()
      .from('users')
      .select('id')
      .eq('discord_id', user.discordId);
    if (error) throw new Error(`Failed to resolve linked siege accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function getPermissions(groupId: string, userIds: string[]) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, userIds);
  if (!snapshot || snapshot.role === 'pending') throw new MemberRequestError(403, 'Forbidden');
  return snapshot;
}

function requirePermission(permissions: string[], permission: string) {
  if (!permissions.includes(permission)) throw new MemberRequestError(403, 'Forbidden');
}

async function readLegacySieges(groupId: string, userIds: string[]) {
  const snapshot = await getPermissions(groupId, userIds);
  if (!snapshot.permissions.some(permission =>
    ['siege_view_rosters', 'siege_create_event', 'siege_edit_rosters'].includes(permission))) {
    throw new MemberRequestError(403, 'Forbidden');
  }
  const { data, error } = await getSupabaseAdmin()
    .from('siege_events')
    .select(`
      *,
      siege_roster (
        *,
        members (
          id, name, race, primary_archetype, secondary_archetype, level, is_main
        )
      )
    `)
    .eq('group_id', groupId)
    .order('starts_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw new Error(`Failed to load siege events: ${error.message}`);
  return data || [];
}

async function mutateLegacySiege(userIds: string[], input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const snapshot = await getPermissions(groupId, userIds);
  const supabase = getSupabaseAdmin();

  if (body.action === 'create_siege') {
    requirePermission(snapshot.permissions, 'siege_create_event');
    const changes = validateEvent(memberObject(body.siege), false);
    const { data, error } = await supabase.from('siege_events').insert({
      ...changes,
      group_id: groupId,
      created_by: snapshot.userId,
    }).select().single();
    if (error) throw new Error(`Failed to create siege: ${error.message}`);
    return data;
  }

  if (body.action === 'sign_up') {
    const siegeId = memberId(body.siege_id);
    const characterId = memberId(body.character_id);
    const { data: siege, error: siegeError } = await supabase.from('siege_events')
      .select('id, is_cancelled').eq('id', siegeId).eq('group_id', groupId).maybeSingle();
    if (siegeError) throw new Error(`Failed to validate siege: ${siegeError.message}`);
    if (!siege) throw new MemberRequestError(404, 'Siege not found');
    if (siege.is_cancelled) throw new MemberRequestError(409, 'Siege is cancelled');
    const roleOptions = new Set(['frontline', 'ranged', 'healer', 'siege_operator', 'scout', 'reserve']);
    if (typeof body.role !== 'string' || !roleOptions.has(body.role)) {
      throw new MemberRequestError(400, 'Invalid siege role');
    }
    if (body.note !== undefined && body.note !== null
      && (typeof body.note !== 'string' || body.note.length > 1000 || body.note.includes('\0'))) {
      throw new MemberRequestError(400, 'Invalid signup note');
    }
    const { data: character, error: characterError } = await supabase.from('members')
      .select('id, user_id').eq('id', characterId).eq('group_id', groupId).in('user_id', userIds).maybeSingle();
    if (characterError) throw new Error(`Failed to validate siege character: ${characterError.message}`);
    if (!character) throw new MemberRequestError(404, 'Character not found for this user in the group');
    const { data: existing, error: existingError } = await supabase.from('siege_roster')
      .select('id, user_id').eq('siege_id', siegeId).eq('character_id', characterId).maybeSingle();
    if (existingError) throw new Error(`Failed to check existing siege signup: ${existingError.message}`);
    if (existing && existing.user_id && !userIds.includes(existing.user_id)) {
      throw new MemberRequestError(403, 'Forbidden');
    }
    const { data, error } = await supabase.from('siege_roster').upsert({
      siege_id: siegeId,
      character_id: characterId,
      user_id: character.user_id,
      role: body.role,
      note: typeof body.note === 'string' ? body.note.trim() || null : null,
    }, { onConflict: 'siege_id,character_id' }).select().single();
    if (error) throw new Error(`Failed to sign up for siege: ${error.message}`);
    return data;
  }

  if (body.action === 'withdraw') {
    const siegeId = memberId(body.siege_id);
    const characterId = memberId(body.character_id);
    const { data: siege, error: siegeError } = await supabase.from('siege_events')
      .select('id').eq('id', siegeId).eq('group_id', groupId).maybeSingle();
    if (siegeError) throw new Error(`Failed to validate siege: ${siegeError.message}`);
    if (!siege) throw new MemberRequestError(404, 'Siege not found');
    const { data: roster, error: rosterError } = await supabase.from('siege_roster')
      .select('id').eq('siege_id', siegeId).eq('character_id', characterId).in('user_id', userIds).maybeSingle();
    if (rosterError) throw new Error(`Failed to locate siege signup: ${rosterError.message}`);
    if (!roster) throw new MemberRequestError(404, 'Siege signup not found');
    const { error } = await supabase.from('siege_roster').delete().eq('id', roster.id);
    if (error) throw new Error(`Failed to withdraw from siege: ${error.message}`);
    return { success: true };
  }

  if (body.action === 'update_roster_status') {
    requirePermission(snapshot.permissions, 'siege_edit_rosters');
    const rosterId = memberId(body.roster_id);
    const statuses = new Set(['signed_up', 'confirmed', 'checked_in', 'no_show']);
    if (typeof body.status !== 'string' || !statuses.has(body.status)) {
      throw new MemberRequestError(400, 'Invalid roster status');
    }
    const { data: roster, error: rosterError } = await supabase.from('siege_roster')
      .select('id, siege_events!inner(group_id)').eq('id', rosterId).eq('siege_events.group_id', groupId).maybeSingle();
    if (rosterError) throw new Error(`Failed to validate siege signup: ${rosterError.message}`);
    if (!roster) throw new MemberRequestError(404, 'Siege signup not found');
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('siege_roster').update({
      status: body.status,
      ...(body.status === 'confirmed' ? { confirmed_at: now } : {}),
      ...(body.status === 'checked_in' ? { checked_in_at: now } : {}),
    }).eq('id', rosterId).select().single();
    if (error) throw new Error(`Failed to update siege signup: ${error.message}`);
    return data;
  }

  const siegeId = memberId(body.siege_id);
  const { data: siege, error: siegeError } = await supabase.from('siege_events')
    .select('id, created_by').eq('id', siegeId).eq('group_id', groupId).maybeSingle();
  if (siegeError) throw new Error(`Failed to load siege: ${siegeError.message}`);
  if (!siege) throw new MemberRequestError(404, 'Siege not found');
  if (siege.created_by !== snapshot.userId && !snapshot.permissions.includes('siege_edit_rosters')) {
    throw new MemberRequestError(403, 'Forbidden');
  }

  if (body.action === 'update_siege') {
    const changes = validateEvent(memberObject(body.changes), true);
    const { data, error } = await supabase.from('siege_events')
      .update({ ...changes, updated_at: new Date().toISOString() }).eq('id', siegeId).select().single();
    if (error) throw new Error(`Failed to update siege: ${error.message}`);
    return data;
  }
  if (body.action === 'cancel_siege') {
    const { data, error } = await supabase.from('siege_events')
      .update({ is_cancelled: true, updated_at: new Date().toISOString() }).eq('id', siegeId).select().single();
    if (error) throw new Error(`Failed to cancel siege: ${error.message}`);
    return data;
  }
  if (body.action === 'set_siege_result') {
    if (!['victory', 'defeat', 'draw'].includes(String(body.result))) {
      throw new MemberRequestError(400, 'Invalid siege result');
    }
    const { data, error } = await supabase.from('siege_events')
      .update({ result: body.result, updated_at: new Date().toISOString() }).eq('id', siegeId).select().single();
    if (error) throw new Error(`Failed to update siege result: ${error.message}`);
    return data;
  }
  throw new MemberRequestError(400, 'Unsupported siege action');
}

function failureResponse(error: unknown) {
  console.error('[sieges] Request failed:', error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Siege request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneSiegeRequest(request: NextRequest, mutate = false) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    if (!mutate) {
      const rawGroupId = request.nextUrl.searchParams.get('group_id');
      if (!rawGroupId) throw new MemberRequestError(400, 'Missing group_id');
      const groupId = memberId(rawGroupId);
      if (getDataBackend() === 'postgres') {
        return NextResponse.json({ sieges: await readStandaloneSieges(user.id, groupId) });
      }
      return NextResponse.json({ sieges: await readLegacySieges(groupId, await getCandidateUserIds(user)) });
    }
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await mutateStandaloneSiege(user.id, input));
    }
    return NextResponse.json(await mutateLegacySiege(await getCandidateUserIds(user), input));
  } catch (error) {
    return failureResponse(error);
  }
}
