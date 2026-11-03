import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import { mutateStandaloneSettings, readStandaloneSettings } from './settings-service';

export async function standaloneSettingsRequest(request: NextRequest, mutate = false) {
  try {
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!mutate) {
      const query = request.nextUrl.searchParams;
      return NextResponse.json(await readStandaloneSettings(userId, query.get('group_id') ?? '', query.get('view'), query.get('fields')));
    }
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    return NextResponse.json(await mutateStandaloneSettings(userId, input));
  } catch (error) {
    console.error('[settings] Standalone request failed:', error);
    return NextResponse.json({ error: error instanceof MemberRequestError ? error.message : 'Settings request failed',
      ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}) },
      { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
