import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getDataBackend } from '@/server/data/backend';
import { listStandalonePublicGroups, searchStandalonePublicGroups } from '@/server/groups/group-repository';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    return null;
  }

  return createClient(url, key);
}

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get('q')?.trim();
  if (query !== undefined && query !== null && (query.length < 2 || query.length > 80)) {
    return NextResponse.json({ error: 'Search query must be between 2 and 80 characters' }, { status: 400 });
  }

  if (getDataBackend() === 'postgres') {
    try {
      const groups = query
        ? await searchStandalonePublicGroups(query)
        : await listStandalonePublicGroups();
      return NextResponse.json({ groups });
    } catch (error) {
      console.error('[groups/public] Standalone public group listing failed:', error);
      return NextResponse.json({ error: 'Failed to load public groups' }, { status: 500 });
    }
  }
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }

  let groupsQuery = supabaseAdmin
    .from('groups')
    .select(query
      ? 'id, name, slug'
      : 'id, slug, name, group_icon_url, public_description, recruitment_open')
    .eq('is_public', true);

  if (query) {
    const literalQuery = query.replace(/[\\%_]/g, '\\$&');
    groupsQuery = groupsQuery.ilike('name', `%${literalQuery}%`)
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .limit(10);
  } else {
    groupsQuery = groupsQuery.order('name', { ascending: true }).order('id', { ascending: true });
  }

  const { data, error } = await groupsQuery;

  if (error) {
    return NextResponse.json({ error: 'Failed to load public groups', details: error.message }, { status: 500 });
  }

  return NextResponse.json({ groups: data || [] });
}