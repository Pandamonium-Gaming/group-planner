import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import { mutateStandaloneEvent, readStandaloneEvents, readStandalonePublicEvents } from './event-service';

export async function standaloneEventRequest(request: NextRequest, mutation = false, publicRead = false) {
  try {
    const query = request.nextUrl.searchParams;
    if (publicRead) return NextResponse.json(await readStandalonePublicEvents(query.get('group_id')));
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!mutation) return NextResponse.json(await readStandaloneEvents(userId, query.get('group_id') ?? '', query.get('game_slug') ?? 'aoc'));
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    return NextResponse.json(await mutateStandaloneEvent(userId, input));
  } catch (error) {
    console.error('[events] Standalone request failed:', error);
    return NextResponse.json({ error: error instanceof MemberRequestError ? error.message : 'Event request failed',
      ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}) },
    { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
