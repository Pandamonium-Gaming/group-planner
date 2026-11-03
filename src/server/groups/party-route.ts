import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import { mutateStandaloneParty, readStandaloneParties } from './party-service';

async function signedUserId() {
  const userId = (await auth())?.user?.id;
  if (!userId) throw new MemberRequestError(401, 'Unauthorized');
  return userId;
}

export async function standalonePartyRequest(request: NextRequest, mutate = false) {
  try {
    const userId = await signedUserId();
    if (!mutate) {
      const groupId = request.nextUrl.searchParams.get('group_id');
      if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
      return NextResponse.json({ parties: await readStandaloneParties(userId, groupId) });
    }
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    return NextResponse.json(await mutateStandaloneParty(userId, input));
  } catch (error) {
    console.error('[parties] Standalone request failed:', error);
    return NextResponse.json({
      error: error instanceof MemberRequestError ? error.message : 'Party request failed',
      ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
    }, { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
