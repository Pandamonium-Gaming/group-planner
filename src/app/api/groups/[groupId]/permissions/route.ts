import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';

type RequestContext = {
  candidateUserIds: string[];
};

async function resolveRequestUserContext(request: NextRequest): Promise<RequestContext | null> {
  const user = await getRequestUser(request);
  if (!user) return null;

  const candidateUserIds = new Set([user.id]);
  if (getDataBackend() === 'supabase' && user.discordId) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (url && key) {
      const supabaseAdmin = createClient(url, key);
      const { data: linkedUsers, error } = await supabaseAdmin
        .from('users')
        .select('id')
        .eq('discord_id', user.discordId);

      if (error) throw new Error(`Failed to resolve linked group accounts: ${error.message}`);
      (linkedUsers || []).forEach((linkedUser) => {
        if (linkedUser?.id) candidateUserIds.add(linkedUser.id);
      });
    }
  }

  return { candidateUserIds: Array.from(candidateUserIds) };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ groupId: string }> }
) {
  try {
    const { groupId } = await context.params;
    if (!groupId) {
      return NextResponse.json({ error: 'Missing groupId' }, { status: 400 });
    }

    const userContext = await resolveRequestUserContext(request);
    if (!userContext) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const snapshot = await getGroupPermissionsSnapshot(groupId, userContext.candidateUserIds);
    if (!snapshot) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    return NextResponse.json({
      groupId: snapshot.groupId,
      userId: snapshot.userId,
      role: snapshot.role,
      permissions: snapshot.permissions,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Server error' },
      { status: 500 }
    );
  }
}
