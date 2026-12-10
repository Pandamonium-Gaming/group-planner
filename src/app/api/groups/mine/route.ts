import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getDataBackend } from '@/server/data/backend';
import { listStandaloneUserGroups } from '@/server/groups/group-repository';
import { getRequestUser } from '@/server/auth/request-user';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key) : null;
}

export async function GET(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    if (getDataBackend() === 'postgres') {
      return NextResponse.json({ groups: await listStandaloneUserGroups(user.id) });
    }

    const supabaseAdmin = getSupabaseAdmin();
    if (!supabaseAdmin) return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });

    const { data, error } = await supabaseAdmin
      .from('group_members')
      .select('role, is_creator, groups(id, slug, name, game, group_icon_url)')
      .eq('user_id', user.id)
      .neq('role', 'pending');

    if (error) {
      return NextResponse.json({ error: 'Failed to load user groups', details: error.message }, { status: 500 });
    }

    const groups = (data || []).flatMap((membership) => {
      const relation = membership.groups;
      const group = Array.isArray(relation) ? relation[0] : relation;
      return group ? [{
        ...group,
        role: membership.role,
        isCreator: membership.is_creator,
      }] : [];
    });

    return NextResponse.json({ groups });
  } catch (error) {
    console.error('[groups/mine] Standalone user group listing failed:', error);
    return NextResponse.json({ error: 'Failed to load user groups' }, { status: 500 });
  }
}
