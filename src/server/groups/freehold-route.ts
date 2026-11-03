import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import { mutateStandaloneFreehold, readStandaloneFreeholds } from './freehold-service';

async function signedUserId() {
  const userId = (await auth())?.user?.id;
  if (!userId) throw new MemberRequestError(401, 'Unauthorized');
  return userId;
}

export async function standaloneFreeholdReadRequest(request: NextRequest) {
  try {
    const userId = await signedUserId();
    const groupId = request.nextUrl.searchParams.get('group_id');
    if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
    return NextResponse.json(await readStandaloneFreeholds(userId, groupId));
  } catch (error) {
    console.error('[freeholds] Standalone request failed:', error);
    return NextResponse.json({
      error: error instanceof MemberRequestError ? error.message : 'Freehold request failed',
      ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
    }, { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}

export async function standaloneFreeholdMutationRequest(request: NextRequest) {
  try {
    const userId = await signedUserId();
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    return NextResponse.json(await mutateStandaloneFreehold(userId, input));
  } catch (error) {
    console.error('[freeholds] Standalone request failed:', error);
    return NextResponse.json({
      error: error instanceof MemberRequestError ? error.message : 'Freehold request failed',
      ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
    }, { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
