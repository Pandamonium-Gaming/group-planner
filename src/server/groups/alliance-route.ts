import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { MemberRequestError, memberId, memberObject } from './member-request';
import { mutateStandaloneAlliance, readStandaloneAlliances, validateAlliance } from './alliance-service';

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
    if (error) throw new Error(`Failed to resolve linked alliance accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function requireSupabaseGroupRole(groupId: string, userIds: string[], allowedRoles: string[]) {
  const { data, error } = await getSupabaseAdmin()
    .from('group_members')
    .select('user_id, role')
    .eq('group_id', groupId)
    .in('user_id', userIds);
  if (error) throw new Error(`Failed to check alliance permissions: ${error.message}`);
  const priority = ['admin', 'officer', 'member', 'trial'];
  const membership = (data || [])
    .filter(row => allowedRoles.includes(row.role))
    .sort((left, right) => priority.indexOf(left.role) - priority.indexOf(right.role))[0];
  if (!membership) throw new MemberRequestError(403, 'Forbidden');
  return membership;
}

function isOfficer(role: string) {
  return role === 'admin' || role === 'officer';
}

async function readSupabaseAlliances(userIds: string[], groupId: string) {
  await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer', 'member', 'trial']);
  const supabase = getSupabaseAdmin();
  const { data: memberships, error: membershipError } = await supabase
    .from('alliance_members')
    .select('id, alliance_id')
    .eq('group_id', groupId)
    .in('status', ['active', 'pending'])
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (membershipError) throw new Error(`Failed to load alliance memberships: ${membershipError.message}`);
  const allianceIds = (memberships || []).map(row => row.alliance_id);
  if (!allianceIds.length) return { alliances: [] };

  const { data, error } = await supabase
    .from('alliances')
    .select(`
      *,
      alliance_members (
        *,
        clans:clan_id (name, slug)
      )
    `)
    .in('id', allianceIds);
  if (error) throw new Error(`Failed to load alliances: ${error.message}`);
  const byId = new Map((data || []).map(alliance => [alliance.id, alliance]));
  return {
    alliances: allianceIds.flatMap(id => {
      const alliance = byId.get(id);
      if (!alliance) return [];
      return [{
        ...alliance,
        members: (alliance.alliance_members || []).map((member: Record<string, unknown>) => ({
          ...member,
          clan: member.clans,
        })),
      }];
    }),
  };
}

async function mutateSupabaseAlliance(userIds: string[], input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const supabase = getSupabaseAdmin();

  if (body.action === 'create_alliance') {
    await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer']);
    const { data: existing, error: existingError } = await supabase.from('alliance_members')
      .select('id').eq('group_id', groupId).eq('status', 'active').limit(1).maybeSingle();
    if (existingError) throw new Error(`Failed to check existing alliance membership: ${existingError.message}`);
    if (existing) throw new MemberRequestError(409, 'This group already leads or belongs to an alliance');
    const changes = validateAlliance(memberObject(body.alliance), false);
    const { data: alliance, error: createError } = await supabase.from('alliances').insert({
      ...changes,
      leader_group_id: groupId,
    }).select().single();
    if (createError) throw new Error(`Failed to create alliance: ${createError.message}`);
    const { error: memberError } = await supabase.from('alliance_members').insert({
      alliance_id: alliance.id,
      group_id: groupId,
      status: 'active',
      is_founder: true,
      can_invite: true,
      can_create_events: true,
      joined_at: new Date().toISOString(),
    });
    if (memberError) throw new Error(`Failed to add founding alliance member: ${memberError.message}`);
    return alliance;
  }

  if (body.action === 'update_alliance' || body.action === 'dissolve_alliance') {
    const allianceId = memberId(body.alliance_id);
    const { data: alliance, error: allianceError } = await supabase.from('alliances')
      .select('id, leader_group_id').eq('id', allianceId).maybeSingle();
    if (allianceError) throw new Error(`Failed to load alliance: ${allianceError.message}`);
    if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
    if (alliance.leader_group_id !== groupId) throw new MemberRequestError(403, 'Forbidden');
    await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer']);

    if (body.action === 'dissolve_alliance') {
      const { error: membersError } = await supabase.from('alliance_members')
        .update({ status: 'dissolved', left_at: new Date().toISOString() }).eq('alliance_id', allianceId);
      if (membersError) throw new Error(`Failed to dissolve alliance memberships: ${membersError.message}`);
      const { error } = await supabase.from('alliances').delete().eq('id', allianceId);
      if (error) throw new Error(`Failed to dissolve alliance: ${error.message}`);
      return { success: true };
    }

    const changes = validateAlliance(memberObject(body.changes), true);
    if (typeof changes.max_guilds === 'number') {
      const { count, error } = await supabase.from('alliance_members')
        .select('id', { count: 'exact', head: true })
        .eq('alliance_id', allianceId).in('status', ['active', 'pending']);
      if (error) throw new Error(`Failed to check alliance capacity: ${error.message}`);
      if (changes.max_guilds < (count || 0)) {
        throw new MemberRequestError(409, 'Alliance capacity cannot be below its current membership');
      }
    }
    const { data, error } = await supabase.from('alliances')
      .update({ ...changes, updated_at: new Date().toISOString() })
      .eq('id', allianceId).select().single();
    if (error) throw new Error(`Failed to update alliance: ${error.message}`);
    return data;
  }

  if (body.action === 'invite_group') {
    const allianceId = memberId(body.alliance_id);
    const targetGroupId = memberId(body.target_group_id);
    const { data: alliance, error: allianceError } = await supabase.from('alliances')
      .select('id, max_guilds').eq('id', allianceId).maybeSingle();
    if (allianceError) throw new Error(`Failed to load alliance: ${allianceError.message}`);
    if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
    const { data: inviter, error: inviterError } = await supabase.from('alliance_members')
      .select('id, status, can_invite').eq('alliance_id', allianceId).eq('group_id', groupId).maybeSingle();
    if (inviterError) throw new Error(`Failed to check alliance invitation permissions: ${inviterError.message}`);
    if (!inviter || inviter.status !== 'active' || !inviter.can_invite) {
      throw new MemberRequestError(403, 'This group cannot invite members to the alliance');
    }
    await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer', 'member', 'trial']);
    if (targetGroupId === groupId) throw new MemberRequestError(400, 'A group cannot invite itself');
    const { data: target, error: targetError } = await supabase.from('clans')
      .select('id').eq('id', targetGroupId).maybeSingle();
    if (targetError) throw new Error(`Failed to check target group: ${targetError.message}`);
    if (!target) throw new MemberRequestError(404, 'Target group not found');
    const { data: current, error: currentError } = await supabase.from('alliance_members')
      .select('id, status').eq('alliance_id', allianceId).eq('group_id', targetGroupId).maybeSingle();
    if (currentError) throw new Error(`Failed to check existing alliance invitation: ${currentError.message}`);
    if (current && current.status !== 'dissolved') {
      throw new MemberRequestError(409, 'This group already has an alliance invitation or membership');
    }
    const { count, error: countError } = await supabase.from('alliance_members')
      .select('id', { count: 'exact', head: true })
      .eq('alliance_id', allianceId).in('status', ['active', 'pending']);
    if (countError) throw new Error(`Failed to check alliance capacity: ${countError.message}`);
    if ((count || 0) >= (alliance.max_guilds ?? 10)) throw new MemberRequestError(409, 'Alliance membership limit reached');
    const values = {
      status: 'pending',
      invited_by: groupId,
      joined_at: null,
      left_at: null,
      is_founder: false,
      can_invite: false,
      can_create_events: false,
    };
    const result = current
      ? await supabase.from('alliance_members').update(values).eq('id', current.id).select().single()
      : await supabase.from('alliance_members').insert({
        alliance_id: allianceId, group_id: targetGroupId, ...values,
      }).select().single();
    if (result.error) throw new Error(`Failed to invite group to alliance: ${result.error.message}`);
    return result.data;
  }

  if (body.action === 'respond_to_invite') {
    const membershipId = memberId(body.member_id);
    await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer']);
    const { data: membership, error: membershipError } = await supabase.from('alliance_members')
      .select('id, alliance_id, status').eq('id', membershipId).eq('group_id', groupId).maybeSingle();
    if (membershipError) throw new Error(`Failed to load alliance invitation: ${membershipError.message}`);
    if (!membership || membership.status !== 'pending') throw new MemberRequestError(404, 'Pending invitation not found');
    const { data: alliance, error: allianceError } = await supabase.from('alliances')
      .select('id, max_guilds').eq('id', membership.alliance_id).maybeSingle();
    if (allianceError) throw new Error(`Failed to load alliance: ${allianceError.message}`);
    if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
    if (body.accept === true) {
      const { count, error } = await supabase.from('alliance_members')
        .select('id', { count: 'exact', head: true })
        .eq('alliance_id', alliance.id).in('status', ['active', 'pending']);
      if (error) throw new Error(`Failed to check alliance capacity: ${error.message}`);
      if ((count || 0) > (alliance.max_guilds ?? 10)) {
        throw new MemberRequestError(409, 'Alliance membership limit reached');
      }
      const { data, error: updateError } = await supabase.from('alliance_members').update({
        status: 'active', joined_at: new Date().toISOString(), left_at: null,
      }).eq('id', membershipId).select().single();
      if (updateError) throw new Error(`Failed to accept alliance invitation: ${updateError.message}`);
      return data;
    }
    if (body.accept !== false) throw new MemberRequestError(400, 'Invitation response must accept or decline');
    const { data, error } = await supabase.from('alliance_members').update({
      status: 'dissolved', joined_at: null, left_at: new Date().toISOString(),
    }).eq('id', membershipId).select().single();
    if (error) throw new Error(`Failed to decline alliance invitation: ${error.message}`);
    return data;
  }

  if (body.action === 'leave_alliance') {
    const allianceId = memberId(body.alliance_id);
    await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer']);
    const { data: alliance, error: allianceError } = await supabase.from('alliances')
      .select('id, leader_group_id').eq('id', allianceId).maybeSingle();
    if (allianceError) throw new Error(`Failed to load alliance: ${allianceError.message}`);
    if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
    if (alliance.leader_group_id === groupId) throw new MemberRequestError(400, 'The leading group must dissolve the alliance');
    const { data, error } = await supabase.from('alliance_members').update({
      status: 'dissolved', left_at: new Date().toISOString(),
    }).eq('alliance_id', allianceId).eq('group_id', groupId).eq('status', 'active').select().maybeSingle();
    if (error) throw new Error(`Failed to leave alliance: ${error.message}`);
    if (!data) throw new MemberRequestError(404, 'Active alliance membership not found');
    return data;
  }

  if (body.action === 'update_member_permissions') {
    const membershipId = memberId(body.member_id);
    const { data: membership, error: membershipError } = await supabase.from('alliance_members')
      .select('id, alliance_id, status').eq('id', membershipId).maybeSingle();
    if (membershipError) throw new Error(`Failed to load alliance membership: ${membershipError.message}`);
    if (!membership) throw new MemberRequestError(404, 'Alliance membership not found');
    const { data: alliance, error: allianceError } = await supabase.from('alliances')
      .select('id, leader_group_id').eq('id', membership.alliance_id).maybeSingle();
    if (allianceError) throw new Error(`Failed to load alliance: ${allianceError.message}`);
    if (!alliance || alliance.leader_group_id !== groupId) throw new MemberRequestError(403, 'Forbidden');
    await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer']);
    if (membership.status !== 'active') throw new MemberRequestError(400, 'Only active members can receive permissions');
    if (typeof body.can_invite !== 'boolean' || typeof body.can_create_events !== 'boolean') {
      throw new MemberRequestError(400, 'Both alliance permissions must be booleans');
    }
    const { data, error } = await supabase.from('alliance_members').update({
      can_invite: body.can_invite,
      can_create_events: body.can_create_events,
    }).eq('id', membershipId).select().single();
    if (error) throw new Error(`Failed to update alliance member permissions: ${error.message}`);
    return data;
  }

  throw new MemberRequestError(400, 'Unsupported alliance action');
}

function failureResponse(error: unknown, action: string) {
  console.error(`[alliance] ${action} failed:`, error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Alliance request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneAllianceReadRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const groupId = request.nextUrl.searchParams.get('group_id');
    if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
    const validatedGroupId = memberId(groupId);
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneAlliances(user.id, validatedGroupId));
    }
    return NextResponse.json(await readSupabaseAlliances(await getCandidateUserIds(user), validatedGroupId));
  } catch (error) {
    return failureResponse(error, 'Read');
  }
}

export async function standaloneAllianceMutationRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await mutateStandaloneAlliance(user.id, input));
    }
    return NextResponse.json(await mutateSupabaseAlliance(await getCandidateUserIds(user), input));
  } catch (error) {
    return failureResponse(error, 'Mutation');
  }
}
