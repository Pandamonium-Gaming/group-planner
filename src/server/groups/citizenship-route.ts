import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { MemberRequestError, memberId, memberObject } from './member-request';
import { mutateStandaloneCitizenship, readStandaloneCitizenships, validateCitizenship } from './citizenship-service';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key);
}

async function getCandidateUserIds(user: NonNullable<Awaited<ReturnType<typeof getRequestUser>>>) {
  const ids = new Set([user.id]);
  if (getDataBackend() === 'supabase' && user.discordId) {
    const { data, error } = await getSupabaseAdmin()
      .from('users')
      .select('id')
      .eq('discord_id', user.discordId);
    if (error) throw new Error(`Failed to resolve linked citizenship accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function requireSupabaseMembership(groupId: string, userIds: string[], allowedRoles: string[]) {
  const { data, error } = await getSupabaseAdmin()
    .from('group_members')
    .select('role, user_id')
    .eq('group_id', groupId)
    .in('user_id', userIds);
  if (error) throw new Error(`Failed to verify citizenship membership: ${error.message}`);
  const priority = ['admin', 'officer', 'member'];
  const member = (data || [])
    .filter(row => allowedRoles.includes(row.role))
    .sort((left, right) => priority.indexOf(left.role) - priority.indexOf(right.role))[0];
  if (!member) throw new MemberRequestError(403, 'Forbidden');
  return member;
}

function failureResponse(error: unknown) {
  console.error('[citizenship] Request failed:', error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Citizenship request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneCitizenshipReadRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const rawGroupId = request.nextUrl.searchParams.get('group_id');
    if (!rawGroupId) throw new MemberRequestError(400, 'Missing group_id');
    const groupId = memberId(rawGroupId);
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneCitizenships(user.id, groupId));
    }

    const candidateUserIds = await getCandidateUserIds(user);
    await requireSupabaseMembership(groupId, candidateUserIds, ['admin', 'officer', 'member']);
    const { data, error } = await getSupabaseAdmin()
      .from('node_citizenships')
      .select(`
        id, character_id, node_name, node_type, node_stage, region,
        is_mayor, is_council_member, became_citizen_at, updated_at,
        members!inner ( clan_id )
      `)
      .eq('members.clan_id', groupId)
      .order('node_name', { ascending: true })
      .order('character_id', { ascending: true });
    if (error) throw new Error(`Failed to load citizenships: ${error.message}`);
    return NextResponse.json({
      citizenships: (data || []).map(({ members: _members, ...row }) => ({
        ...row,
        region: row.region || undefined,
        is_mayor: row.is_mayor || false,
        is_council_member: row.is_council_member || false,
      })),
    });
  } catch (error) {
    return failureResponse(error);
  }
}

export async function standaloneCitizenshipMutationRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await mutateStandaloneCitizenship(user.id, input));
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new MemberRequestError(400, 'Expected an object');
    }
    const body = input as Record<string, unknown>;
    if (typeof body.group_id !== 'string' || typeof body.character_id !== 'string') {
      throw new MemberRequestError(400, 'Missing citizenship scope');
    }
    const groupId = memberId(body.group_id);
    const characterId = memberId(body.character_id);
    const candidateUserIds = await getCandidateUserIds(user);
    const member = await requireSupabaseMembership(groupId, candidateUserIds, ['admin', 'officer', 'member']);
    const supabase = getSupabaseAdmin();
    const { data: character, error: characterError } = await supabase
      .from('members')
      .select('id, user_id')
      .eq('id', characterId)
      .eq('clan_id', groupId)
      .maybeSingle();
    if (characterError) throw new Error(`Failed to validate citizenship character: ${characterError.message}`);
    if (!character) throw new MemberRequestError(404, 'Character not found in this group');
    const isOfficer = member.role === 'admin' || member.role === 'officer';
    const isOwner = typeof character.user_id === 'string' && candidateUserIds.includes(character.user_id);
    if (!isOfficer && !isOwner) throw new MemberRequestError(403, 'Forbidden');

    if (body.action === 'set_citizenship') {
      const changes = validateCitizenship(memberObject(body.citizenship));
      const { data, error } = await supabase.from('node_citizenships').upsert({
        character_id: characterId,
        ...changes,
        region: changes.region ?? null,
        is_mayor: changes.is_mayor ?? false,
        is_council_member: changes.is_council_member ?? false,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'character_id' }).select().single();
      if (error) throw new Error(`Failed to save citizenship: ${error.message}`);
      return NextResponse.json(data);
    }
    if (body.action === 'remove_citizenship') {
      const { error } = await supabase.from('node_citizenships').delete().eq('character_id', characterId);
      if (error) throw new Error(`Failed to remove citizenship: ${error.message}`);
      return NextResponse.json({ success: true });
    }
    throw new MemberRequestError(400, 'Unsupported citizenship action');
  } catch (error) {
    return failureResponse(error);
  }
}
