import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError, mutateStandaloneMember, readStandaloneMembers } from './member-service';

function failure(error: unknown) {
  if (error instanceof MemberRequestError) {
    console.warn('[members] Standalone request rejected:', error.message);
    return NextResponse.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status });
  }
  console.error('[members] Standalone database request failed:', error);
  return NextResponse.json({ error: 'Member request failed' }, { status: 500 });
}

export async function getStandaloneMembers(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const query = request.nextUrl.searchParams;
    return NextResponse.json(await readStandaloneMembers(session.user.id, {
      groupId: query.get('group_id') || '', gameSlug: query.get('game_slug') || 'aoc',
      view: query.get('view') || 'characters', includePending: query.get('include_pending') === 'true',
    }));
  } catch (error) { return failure(error); }
}

export async function postStandaloneMember(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    let payload: unknown;
    try { payload = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    return NextResponse.json(await mutateStandaloneMember(session.user.id, payload));
  } catch (error) { return failure(error); }
}
