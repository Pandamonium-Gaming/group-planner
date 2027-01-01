import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/data/backend';
import { getRequestUser } from '@/server/auth/request-user';
import { createStandaloneGroup } from '@/server/groups/group-service';

function isUniqueConstraintViolation(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'code' in error
    && (error.code === 'P2002' || error.code === '23505');
}

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function createSupabaseGroup(userId: string, slug: string, name: string) {
  const supabaseAdmin = getSupabaseAdmin();
  if (!supabaseAdmin) throw new Error('Server missing Supabase service credentials');

  const { data: group, error: groupError } = await supabaseAdmin.rpc('create_group_with_creator', {
    p_user_id: userId,
    p_slug: slug,
    p_name: name,
  });
  if (groupError) throw groupError;
  if (!group) throw new Error('Supabase group creation returned no group');
  return group;
}

export async function POST(request: NextRequest) {
  const backend = getDataBackend();
  const userId = backend === 'postgres'
    ? (await auth())?.user?.id
    : (await getRequestUser(request))?.id;
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const { slug, name } = payload as Record<string, unknown>;
  if (typeof slug !== 'string' || typeof name !== 'string'
    || !slug.trim() || slug.trim().length > 50 || /[\u0000-\u001f]/.test(slug)
    || !name.trim() || name.trim().length > 100 || /[\u0000-\u001f]/.test(name)) {
    return NextResponse.json({ error: 'Invalid group name or slug' }, { status: 400 });
  }

  try {
    const group = backend === 'postgres'
      ? await createStandaloneGroup(userId, slug.trim(), name.trim())
      : await createSupabaseGroup(userId, slug.trim(), name.trim());
    return NextResponse.json({ group }, { status: 201 });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) {
      return NextResponse.json({ error: 'A group with this slug already exists' }, { status: 409 });
    }
    console.error('[groups] Standalone group creation failed:', error);
    return NextResponse.json({ error: 'Failed to create group' }, { status: 500 });
  }
}
