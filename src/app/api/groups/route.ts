import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/data/backend';
import { createStandaloneGroup } from '@/server/groups/group-service';

function isUniqueConstraintViolation(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === 'P2002';
}

export async function POST(request: NextRequest) {
  if (getDataBackend() !== 'postgres') {
    return NextResponse.json({ error: 'Group creation requires the PostgreSQL backend' }, { status: 503 });
  }

  const userId = (await auth())?.user?.id;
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
    const group = await createStandaloneGroup(userId, slug.trim(), name.trim());
    return NextResponse.json({ group }, { status: 201 });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) {
      return NextResponse.json({ error: 'A group with this slug already exists' }, { status: 409 });
    }
    console.error('[groups] Standalone group creation failed:', error);
    return NextResponse.json({ error: 'Failed to create group' }, { status: 500 });
  }
}
