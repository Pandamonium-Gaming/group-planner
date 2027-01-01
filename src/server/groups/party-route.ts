import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import type { PartyRole } from '@/lib/types';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { MemberRequestError, memberId, memberObject } from './member-request';
import {
  canEdit,
  mutateStandaloneParty,
  readStandaloneParties,
  validatePartyChanges,
} from './party-service';

type RequestUser = NonNullable<Awaited<ReturnType<typeof getRequestUser>>>;
const partyRoles = new Set<PartyRole>(['tank', 'cleric', 'bard', 'ranged_dps', 'melee_dps']);

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key);
}

async function candidateUserIds(user: RequestUser) {
  const ids = new Set([user.id]);
  if (getDataBackend() === 'supabase' && user.discordId) {
    const { data, error } = await getSupabaseAdmin().from('users').select('id').eq('discord_id', user.discordId);
    if (error) throw new Error(`Failed to resolve linked party accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function permissionsFor(groupId: string, userIds: string[]) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, userIds);
  if (!snapshot) throw new MemberRequestError(403, 'Forbidden');
  return snapshot;
}

async function readLegacyParties(groupId: string, userIds: string[]) {
  const snapshot = await permissionsFor(groupId, userIds);
  if (!snapshot.permissions.includes('parties_read')) throw new MemberRequestError(403, 'Forbidden');
  const { data, error } = await getSupabaseAdmin().from('parties')
    .select('*, party_roster(*)')
    .eq('group_id', groupId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: true });
  if (error) throw new Error(`Failed to load parties: ${error.message}`);
  return data || [];
}

async function mutateLegacyParty(userIds: string[], input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const snapshot = await permissionsFor(groupId, userIds);
  const supabase = getSupabaseAdmin();

  if (body.action === 'create_party') {
    if (!snapshot.permissions.includes('parties_create')) throw new MemberRequestError(403, 'Forbidden');
    const changes = validatePartyChanges(memberObject(body.party), false);
    const { data, error } = await supabase.from('parties').insert({
      ...changes,
      group_id: groupId,
      created_by: snapshot.userId,
    }).select().single();
    if (error) throw new Error(`Failed to create party: ${error.message}`);
    return { party: data };
  }

  const partyId = memberId(body.party_id);
  const { data: party, error: partyError } = await supabase.from('parties')
    .select('*').eq('id', partyId).eq('group_id', groupId).maybeSingle();
  if (partyError) throw new Error(`Failed to load party: ${partyError.message}`);
  if (!party) throw new MemberRequestError(404, 'Party not found');
  const canManage = canEdit(party.created_by, snapshot.userId, snapshot.permissions);

  if (body.action === 'update_party') {
    if (!canManage) throw new MemberRequestError(403, 'Forbidden');
    const changes = validatePartyChanges(memberObject(body.changes), true);
    const { data, error } = await supabase.from('parties')
      .update({ ...changes, updated_at: new Date().toISOString() })
      .eq('id', partyId).eq('group_id', groupId).select().single();
    if (error) throw new Error(`Failed to update party: ${error.message}`);
    return { party: data };
  }
  if (body.action === 'delete_party') {
    const allowed = (party.created_by === snapshot.userId && snapshot.permissions.includes('parties_delete_own'))
      || snapshot.permissions.includes('parties_delete_any');
    if (!allowed) throw new MemberRequestError(403, 'Forbidden');
    const { error } = await supabase.from('parties').delete().eq('id', partyId).eq('group_id', groupId);
    if (error) throw new Error(`Failed to delete party: ${error.message}`);
    return { success: true };
  }
  if (!canManage) throw new MemberRequestError(403, 'Forbidden');

  if (body.action === 'assign_character') {
    const characterId = memberId(body.character_id);
    if (typeof body.role !== 'string' || !partyRoles.has(body.role as PartyRole)) {
      throw new MemberRequestError(400, 'Invalid party role');
    }
    const { data: character, error: characterError } = await supabase.from('members')
      .select('id').eq('id', characterId).eq('group_id', groupId).maybeSingle();
    if (characterError) throw new Error(`Failed to validate party character: ${characterError.message}`);
    if (!character) throw new MemberRequestError(404, 'Character not found in this group');
    const { data, error } = await supabase.from('party_roster').upsert({
      party_id: partyId,
      character_id: characterId,
      role: body.role,
      assigned_at: new Date().toISOString(),
    }, { onConflict: 'party_id,character_id' }).select().single();
    if (error) throw new Error(`Failed to assign party character: ${error.message}`);
    return data;
  }

  const characterId = memberId(body.character_id);
  const { data: roster, error: rosterError } = await supabase.from('party_roster')
    .select('id').eq('party_id', partyId).eq('character_id', characterId).maybeSingle();
  if (rosterError) throw new Error(`Failed to load party roster entry: ${rosterError.message}`);
  if (!roster) throw new MemberRequestError(404, 'Party roster entry not found');

  if (body.action === 'remove_character') {
    const { error } = await supabase.from('party_roster').delete().eq('id', roster.id);
    if (error) throw new Error(`Failed to remove party character: ${error.message}`);
    return { success: true };
  }
  if (body.action === 'update_roster_role') {
    if (typeof body.role !== 'string' || !partyRoles.has(body.role as PartyRole)) {
      throw new MemberRequestError(400, 'Invalid party role');
    }
    const { data, error } = await supabase.from('party_roster')
      .update({ role: body.role }).eq('id', roster.id).select().single();
    if (error) throw new Error(`Failed to update party role: ${error.message}`);
    return data;
  }
  if (body.action === 'toggle_confirmed') {
    if (typeof body.confirmed !== 'boolean') throw new MemberRequestError(400, 'Invalid confirmation flag');
    const { data, error } = await supabase.from('party_roster')
      .update({ is_confirmed: body.confirmed }).eq('id', roster.id).select().single();
    if (error) throw new Error(`Failed to update party confirmation: ${error.message}`);
    return data;
  }
  throw new MemberRequestError(400, 'Unsupported party action');
}

function failureResponse(error: unknown) {
  console.error('[parties] Request failed:', error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Party request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standalonePartyRequest(request: NextRequest, mutate = false) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const userIds = await candidateUserIds(user);
    if (!mutate) {
      const groupId = request.nextUrl.searchParams.get('group_id');
      if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
      const parties = getDataBackend() === 'postgres'
        ? await readStandaloneParties(user.id, groupId)
        : await readLegacyParties(memberId(groupId), userIds);
      return NextResponse.json({ parties });
    }
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    const result = getDataBackend() === 'postgres'
      ? await mutateStandaloneParty(user.id, input)
      : await mutateLegacyParty(userIds, input);
    return NextResponse.json(result);
  } catch (error) {
    return failureResponse(error);
  }
}
