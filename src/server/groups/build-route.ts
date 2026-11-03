import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import { mutateStandaloneBuild, readStandaloneBuilds } from './build-service';

export async function standaloneBuildRequest(request: NextRequest, mutate = false) {
  try {
    const userId = (await auth())?.user?.id ?? null;
    if (!mutate) {
      return NextResponse.json(await readStandaloneBuilds(userId, request.nextUrl.searchParams.get('group_id'),
        request.nextUrl.searchParams.get('comments_for')));
    }
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    return NextResponse.json(await mutateStandaloneBuild(userId, input));
  } catch (error) {
    console.error('[builds] Standalone request failed:', error);
    return NextResponse.json({ error: error instanceof MemberRequestError ? error.message : 'Build request failed' },
      { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
