import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import { mutateStandaloneShip, readStandaloneShips } from './ship-service';

export async function standaloneShipRequest(request: NextRequest, action: 'read' | 'add' | 'delete') {
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (action === 'read') {
      return NextResponse.json(await readStandaloneShips(session.user.id, request.nextUrl.searchParams.get('group_id') || '',
        request.nextUrl.searchParams.get('game_slug') || 'starcitizen'));
    }
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    return NextResponse.json(await mutateStandaloneShip(session.user.id, input, action));
  } catch (error) {
    console.error('[ships] Standalone request failed:', error);
    return NextResponse.json({ error: error instanceof MemberRequestError ? error.message : 'Ship request failed' },
      { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
