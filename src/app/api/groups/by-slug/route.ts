import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getDataBackend } from '@/server/data/backend';
import { findStandaloneGroupBySlug, standaloneGroupLookupColumns } from '@/server/groups/group-repository';
import { getRequestUser } from '@/server/auth/request-user';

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
  const slug = searchParams.get('slug');

  if (!slug) {
    return NextResponse.json({ error: 'Missing slug' }, { status: 400 });
  }

  const user = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (getDataBackend() === 'postgres') {
    try {
      const group = await findStandaloneGroupBySlug(slug);
      if (!group) return NextResponse.json({ error: 'Group not found' }, { status: 404 });
      return NextResponse.json({ group });
    } catch (error) {
      console.error('[groups/by-slug] Standalone group lookup failed:', error);
      return NextResponse.json({ error: 'Failed to load group' }, { status: 500 });
    }
  }

  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }

  const { data, error } = await supabaseAdmin
    .from('groups')
    .select(standaloneGroupLookupColumns)
    .eq('slug', slug)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: 'Failed to load group', details: error.message }, { status: 500 });
  }

  if (!data) {
    return NextResponse.json({ error: 'Group not found' }, { status: 404 });
  }

  return NextResponse.json({ group: data });
}