import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getDataBackend } from '@/server/data/backend';
import { standaloneBuildRequest } from '@/server/groups/build-route';
import { getRequestUser } from '@/server/auth/request-user';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    return null;
  }

  return createClient(url, key);
}

async function resolveSessionUserId(request: NextRequest) {
  return (await getRequestUser(request))?.id ?? null;
}

async function canReadGuildBuilds(
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  userId: string | null,
  groupId: string | null
) {
  if (!userId || !groupId) return { allowed: false, error: null };
  const { data, error } = await supabaseAdmin
    .from('group_members')
    .select('role')
    .eq('group_id', groupId)
    .eq('user_id', userId)
    .maybeSingle();

  const membership = data as { role: string } | null;
  return {
    allowed: !!membership && ['admin', 'officer', 'member'].includes(membership.role),
    error: error?.message ?? null,
  };
}

type BuildMutationPayload =
  | {
      action: 'create';
      group_id: string | null;
      data: Record<string, unknown>;
    }
  | {
      action: 'update';
      id: string;
      data: Record<string, unknown>;
    }
  | {
      action: 'delete';
      id: string;
    }
  | {
      action: 'copy';
      id: string;
      group_id: string | null;
    }
  | {
      action: 'like';
      id: string;
    }
  | {
      action: 'unlike';
      id: string;
    }
  | {
      action: 'add_comment';
      build_id: string;
      content: string;
      parent_id?: string;
    };

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneBuildRequest(request);
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const groupId = searchParams.get('group_id');
  const commentsBuildId = searchParams.get('comments_for');
  const currentUserId = await resolveSessionUserId(request);

  if (commentsBuildId) {
    const { data: build, error: buildError } = await supabaseAdmin
      .from('builds')
      .select('visibility, created_by, group_id')
      .eq('id', commentsBuildId)
      .maybeSingle();

    if (buildError) {
      return NextResponse.json({ error: 'Failed to load build', details: buildError.message }, { status: 500 });
    }

    if (!build) {
      return NextResponse.json({ error: 'Build not found' }, { status: 404 });
    }

    let canReadComments = build.visibility === 'public' || build.created_by === currentUserId;
    if (!canReadComments && build.visibility === 'guild' && build.group_id) {
      const access = await canReadGuildBuilds(supabaseAdmin, currentUserId, build.group_id);
      if (access.error) {
        return NextResponse.json({ error: 'Failed to verify build visibility', details: access.error }, { status: 500 });
      }
      canReadComments = access.allowed;
    }

    if (!canReadComments) {
      return NextResponse.json({ error: 'Build not found' }, { status: 404 });
    }

    const { data, error } = await supabaseAdmin
      .from('build_comments')
      .select(`
        *,
        users:user_id (display_name)
      `)
      .eq('build_id', commentsBuildId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });

    if (error) {
      return NextResponse.json({ error: 'Failed to load build comments', details: error.message }, { status: 500 });
    }

    const comments = (data || []).map((comment) => ({
      ...comment,
      user: comment.users,
    }));

    return NextResponse.json({ comments });
  }

  let query = supabaseAdmin
    .from('builds')
    .select(`
      *,
      users:created_by (display_name)
    `)
    .order('likes_count', { ascending: false });

  if (currentUserId && groupId) {
    const access = await canReadGuildBuilds(supabaseAdmin, currentUserId, groupId);
    if (access.error) {
      return NextResponse.json({ error: 'Failed to verify build visibility', details: access.error }, { status: 500 });
    }
    const visibilityFilter = access.allowed
      ? `visibility.eq.public,created_by.eq.${currentUserId},and(visibility.eq.guild,group_id.eq.${groupId})`
      : `visibility.eq.public,created_by.eq.${currentUserId}`;
    query = query.or(visibilityFilter);
  } else if (currentUserId) {
    query = query.or(`visibility.eq.public,created_by.eq.${currentUserId}`);
  } else {
    query = query.eq('visibility', 'public');
  }

  const { data, error } = await query.order('id', { ascending: true }).limit(100);
  if (error) {
    return NextResponse.json({ error: 'Failed to load builds', details: error.message }, { status: 500 });
  }

  let likedIds: string[] = [];
  if (currentUserId) {
    const { data: likes, error: likesError } = await supabaseAdmin
      .from('build_likes')
      .select('build_id')
      .eq('user_id', currentUserId);

    if (likesError) {
      return NextResponse.json({ error: 'Failed to load build likes', details: likesError.message }, { status: 500 });
    }

    likedIds = (likes || []).map((like) => like.build_id);
  }

  const builds = (data || []).map((build) => ({
    ...build,
    creator: build.users,
    is_liked: likedIds.includes(build.id),
  }));

  return NextResponse.json({ builds, current_user_id: currentUserId });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneBuildRequest(request, true);
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }

  const currentUserId = await resolveSessionUserId(request);
  if (!currentUserId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const payload = (await request.json()) as BuildMutationPayload;

  if (payload.action === 'create') {
    const { data, error } = await supabaseAdmin
      .from('builds')
      .insert({
        created_by: currentUserId,
        group_id: payload.group_id,
        ...payload.data,
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: 'Failed to create build', details: error.message }, { status: 500 });
    }

    return NextResponse.json({ build: data });
  }

  if (payload.action === 'update') {
    const { error } = await supabaseAdmin
      .from('builds')
      .update({ ...payload.data, updated_at: new Date().toISOString() })
      .eq('id', payload.id)
      .eq('created_by', currentUserId);

    if (error) {
      return NextResponse.json({ error: 'Failed to update build', details: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  }

  if (payload.action === 'delete') {
    const { error } = await supabaseAdmin
      .from('builds')
      .delete()
      .eq('id', payload.id)
      .eq('created_by', currentUserId);

    if (error) {
      return NextResponse.json({ error: 'Failed to delete build', details: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  }

  if (payload.action === 'copy') {
    const { data: original, error: originalError } = await supabaseAdmin
      .from('builds')
      .select('*')
      .eq('id', payload.id)
      .maybeSingle();

    if (originalError) {
      return NextResponse.json({ error: 'Failed to load source build', details: originalError.message }, { status: 500 });
    }

    if (!original) {
      return NextResponse.json({ error: 'Build not found' }, { status: 404 });
    }

    const { data: copied, error: copyError } = await supabaseAdmin
      .from('builds')
      .insert({
        created_by: currentUserId,
        group_id: payload.group_id,
        name: `${original.name} (Copy)`,
        description: original.description,
        primary_archetype: original.primary_archetype,
        secondary_archetype: original.secondary_archetype,
        skills: original.skills,
        augments: original.augments,
        equipment: original.equipment,
        stats: original.stats,
        tags: original.tags,
        role: original.role,
        visibility: 'private',
      })
      .select()
      .single();

    if (copyError) {
      return NextResponse.json({ error: 'Failed to copy build', details: copyError.message }, { status: 500 });
    }

    await supabaseAdmin
      .from('builds')
      .update({ copies_count: (original.copies_count || 0) + 1 })
      .eq('id', payload.id);

    return NextResponse.json({ build: copied });
  }

  if (payload.action === 'like') {
    const { error: likeError } = await supabaseAdmin
      .from('build_likes')
      .insert({ build_id: payload.id, user_id: currentUserId });

    if (likeError && likeError.code !== '23505') {
      return NextResponse.json({ error: 'Failed to like build', details: likeError.message }, { status: 500 });
    }

    const { data: build } = await supabaseAdmin
      .from('builds')
      .select('likes_count')
      .eq('id', payload.id)
      .maybeSingle();

    if (build) {
      await supabaseAdmin
        .from('builds')
        .update({ likes_count: (build.likes_count || 0) + 1 })
        .eq('id', payload.id);
    }

    return NextResponse.json({ success: true });
  }

  if (payload.action === 'unlike') {
    const { error: unlikeError } = await supabaseAdmin
      .from('build_likes')
      .delete()
      .eq('build_id', payload.id)
      .eq('user_id', currentUserId);

    if (unlikeError) {
      return NextResponse.json({ error: 'Failed to unlike build', details: unlikeError.message }, { status: 500 });
    }

    const { data: build } = await supabaseAdmin
      .from('builds')
      .select('likes_count')
      .eq('id', payload.id)
      .maybeSingle();

    if (build && (build.likes_count || 0) > 0) {
      await supabaseAdmin
        .from('builds')
        .update({ likes_count: (build.likes_count || 0) - 1 })
        .eq('id', payload.id);
    }

    return NextResponse.json({ success: true });
  }

  if (payload.action === 'add_comment') {
    const { error } = await supabaseAdmin
      .from('build_comments')
      .insert({
        build_id: payload.build_id,
        user_id: currentUserId,
        content: payload.content,
        parent_id: payload.parent_id,
      });

    if (error) {
      return NextResponse.json({ error: 'Failed to add comment', details: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
}