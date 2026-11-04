import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getDataBackend } from '@/server/data/backend';
import { MemberRequestError } from '@/server/groups/member-request';
import { readStandalonePublicGroup } from '@/server/groups/public-service';

// Create service role client only if key is available
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  
  if (!url || !key) {
    return null;
  }
  
  return createClient(url, key);
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const clanSlug = searchParams.get('slug');

  if (!clanSlug) {
    return NextResponse.json({ error: 'Missing slug' }, { status: 400 });
  }

  if (getDataBackend() === 'postgres') {
    try {
      return NextResponse.json(await readStandalonePublicGroup(clanSlug));
    } catch (error) {
      if (error instanceof MemberRequestError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      console.error('[clan-public] Standalone public group read failed:', error);
      return NextResponse.json({ error: 'Failed to load public group' }, { status: 500 });
    }
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }

  try {
    // Get clan
    const { data: clan, error: clanError } = await supabaseAdmin
      .from('groups')
      .select('id, name, slug, is_public, recruitment_open, recruitment_message, public_description')
      .eq('slug', clanSlug)
      .maybeSingle();

    if (clanError) {
      console.error('Error fetching public clan:', clanError);
      return NextResponse.json({ error: 'Server error' }, { status: 500 });
    }

    if (!clan) {
      return NextResponse.json({ error: 'Clan not found' }, { status: 404 });
    }

    // Check if public
    if (!clan.is_public) {
      return NextResponse.json({ error: 'Clan is not public' }, { status: 403 });
    }

    // Get member count (approved members = not pending)
    const { count: memberCount, error: memberCountError } = await supabaseAdmin
      .from('group_members')
      .select('*', { count: 'exact', head: true })
      .eq('group_id', clan.id)
      .in('role', ['admin', 'officer', 'member']);

    // Get upcoming events count
    const { count: eventCount, error: eventCountError } = await supabaseAdmin
      .from('events')
      .select('*', { count: 'exact', head: true })
      .eq('group_id', clan.id)
      .eq('is_cancelled', false)
      .gte('starts_at', new Date().toISOString());

    // Get character count for profession coverage
    const { count: characterCount, error: characterCountError } = await supabaseAdmin
      .from('members')
      .select('*', { count: 'exact', head: true })
      .eq('group_id', clan.id);

    const countErrors = [memberCountError, eventCountError, characterCountError].filter(Boolean);
    if (countErrors.length) {
      console.error('Error fetching public clan counts:', countErrors);
      return NextResponse.json({ error: 'Server error' }, { status: 500 });
    }

    // Games the group has configured (public, non-sensitive); used by the recruitment form
    const { data: groupGames, error: gamesError } = await supabaseAdmin
      .from('group_games')
      .select('game_slug, archived')
      .eq('group_id', clan.id);

    // An empty list means "legacy group, every game"; never fabricate it from a failed query.
    if (gamesError || !groupGames) {
      console.error('Error fetching public clan games:', gamesError);
      return NextResponse.json({ error: 'Server error' }, { status: 500 });
    }

    return NextResponse.json({
      clan,
      groupGames,
      memberCount: memberCount || 0,
      characterCount: characterCount || 0,
      upcomingEvents: eventCount || 0,
    });
  } catch (error) {
    console.error('Error fetching public clan data:', error);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
