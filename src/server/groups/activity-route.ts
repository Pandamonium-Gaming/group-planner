import { NextRequest, NextResponse } from 'next/server';
import { MemberRequestError } from './member-request';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { createClient } from '@supabase/supabase-js';
import {
  acknowledgeStandaloneInactivityAlert,
  logStandaloneActivity,
  readStandaloneActivity,
} from './activity-service';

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
    if (error) throw new Error(`Failed to resolve linked activity accounts: ${error.message}`);
    for (const row of data || []) if (row.id) ids.add(row.id);
  }
  return [...ids];
}

async function requireSupabaseMembership(groupId: string, userIds: string[], allowedRoles: string[]) {
  const { data, error } = await getSupabaseAdmin()
    .from('group_members')
    .select('user_id, role')
    .eq('group_id', groupId)
    .in('user_id', userIds);
  if (error) throw new Error(`Failed to check activity permissions: ${error.message}`);
  const membership = (data || []).find(row => allowedRoles.includes(row.role));
  if (!membership) throw new MemberRequestError(403, 'Forbidden');
  return membership;
}

function requestError(error: unknown, action: string) {
  console.error(`[activity] ${action} failed:`, error);
  return NextResponse.json({
    error: error instanceof MemberRequestError ? error.message : 'Activity request failed',
    ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
  }, { status: error instanceof MemberRequestError ? error.status : 500 });
}

export async function standaloneActivityReadRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    const groupId = request.nextUrl.searchParams.get('group_id');
    if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneActivity(user.id, groupId));
    }

    const userIds = await getCandidateUserIds(user);
    const membership = await requireSupabaseMembership(groupId, userIds, ['admin', 'officer', 'member', 'trial']);
    const isOfficer = membership.role === 'admin' || membership.role === 'officer';
    const supabase = getSupabaseAdmin();
    const [{ data: summaries, error: summaryError }, { data: alerts, error: alertError }] = await Promise.all([
      supabase.from('member_activity_summary').select('*').eq('group_id', groupId)
        .order('total_activities_30d', { ascending: false }).order('user_id', { ascending: true }),
      isOfficer
        ? supabase.from('inactivity_alerts').select('*').eq('group_id', groupId).eq('is_acknowledged', false)
          .order('days_inactive', { ascending: false }).order('id', { ascending: true })
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (summaryError) throw new Error(`Failed to load activity summaries: ${summaryError.message}`);
    if (alertError) throw new Error(`Failed to load inactivity alerts: ${alertError.message}`);

    const visibleSummaries = isOfficer ? summaries || [] : (summaries || []).filter(row => row.user_id === membership.user_id);
    const visibleUserIds = [...new Set([
      ...visibleSummaries.map(row => row.user_id).filter((id): id is string => typeof id === 'string'),
      ...(alerts || []).map(row => row.user_id).filter((id): id is string => typeof id === 'string'),
    ])];
    const usersResult = visibleUserIds.length
      ? await supabase.from('users').select('id, display_name').in('id', visibleUserIds)
      : { data: [], error: null };
    if (usersResult.error) throw new Error(`Failed to load activity member names: ${usersResult.error.message}`);
    const users = new Map((usersResult.data || []).map(row => [row.id, { display_name: row.display_name }]));
    return NextResponse.json({
      summaries: visibleSummaries.map(row => ({ ...row, user: users.get(row.user_id) || null })),
      alerts: (alerts || []).map(row => ({ ...row, user: users.get(row.user_id) || null })),
    });
  } catch (error) {
    return requestError(error, 'Read');
  }
}

export async function standaloneActivityMutationRequest(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) throw new MemberRequestError(401, 'Unauthorized');
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new MemberRequestError(400, 'Expected an object');
    }
    const body = input as Record<string, unknown>;
    if (getDataBackend() === 'postgres') {
      if (body.action === 'log_activity') {
        return NextResponse.json(await logStandaloneActivity(user.id, body));
      }
      if (body.action === 'acknowledge_alert') {
        if (typeof body.group_id !== 'string' || typeof body.alert_id !== 'string') {
          throw new MemberRequestError(400, 'Missing alert scope');
        }
        return NextResponse.json(await acknowledgeStandaloneInactivityAlert(user.id, body.group_id, body.alert_id));
      }
      throw new MemberRequestError(400, 'Unsupported activity action');
    }

    if (typeof body.group_id !== 'string' || !body.group_id) throw new MemberRequestError(400, 'Missing group_id');
    const userIds = await getCandidateUserIds(user);
    if (body.action === 'log_activity') {
      const membership = await requireSupabaseMembership(body.group_id, userIds, ['admin', 'officer', 'member', 'trial']);
      const allowedTypes = new Set([
        'login', 'event_signup', 'event_attend', 'siege_participate', 'caravan_escort',
        'bank_deposit', 'loot_received', 'dkp_earned', 'character_update', 'profession_update',
      ]);
      if (typeof body.activity_type !== 'string' || !allowedTypes.has(body.activity_type)) {
        throw new MemberRequestError(400, 'Invalid activity type');
      }
      if (body.description !== undefined && body.description !== null
        && (typeof body.description !== 'string' || body.description.length > 2000 || body.description.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid activity description');
      }
      let characterId: string | null = null;
      if (body.character_id !== undefined && body.character_id !== null) {
        if (typeof body.character_id !== 'string' || !body.character_id) throw new MemberRequestError(400, 'Invalid character');
        characterId = body.character_id;
        const { data: character, error } = await getSupabaseAdmin().from('characters').select('id')
          .eq('id', characterId).eq('group_id', body.group_id).eq('user_id', membership.user_id).maybeSingle();
        if (error) throw new Error(`Failed to validate activity character: ${error.message}`);
        if (!character) throw new MemberRequestError(404, 'Character not found for this user in the group');
      }
      const { data, error } = await getSupabaseAdmin().from('activity_log').insert({
        group_id: body.group_id,
        user_id: membership.user_id,
        character_id: characterId,
        activity_type: body.activity_type,
        description: typeof body.description === 'string' ? body.description.trim() || null : null,
      }).select().single();
      if (error) throw new Error(`Failed to log activity: ${error.message}`);
      return NextResponse.json(data);
    }
    if (body.action === 'acknowledge_alert') {
      if (typeof body.alert_id !== 'string' || !body.alert_id) throw new MemberRequestError(400, 'Missing alert scope');
      const membership = await requireSupabaseMembership(body.group_id, userIds, ['admin', 'officer']);
      const { data, error } = await getSupabaseAdmin().from('inactivity_alerts')
        .update({ is_acknowledged: true, acknowledged_by: membership.user_id, acknowledged_at: new Date().toISOString() })
        .eq('id', body.alert_id).eq('group_id', body.group_id).select('id').maybeSingle();
      if (error) throw new Error(`Failed to acknowledge inactivity alert: ${error.message}`);
      if (!data) throw new MemberRequestError(404, 'Inactivity alert not found');
      return NextResponse.json(data);
    }
    throw new MemberRequestError(400, 'Unsupported activity action');
  } catch (error) {
    return requestError(error, 'Mutation');
  }
}
