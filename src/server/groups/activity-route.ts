import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { MemberRequestError } from './member-request';
import {
  acknowledgeStandaloneInactivityAlert,
  logStandaloneActivity,
  readStandaloneActivity,
} from './activity-service';

async function signedUserId() {
  const userId = (await auth())?.user?.id;
  if (!userId) throw new MemberRequestError(401, 'Unauthorized');
  return userId;
}

export async function standaloneActivityReadRequest(request: NextRequest) {
  try {
    const userId = await signedUserId();
    const groupId = request.nextUrl.searchParams.get('group_id');
    if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
    return NextResponse.json(await readStandaloneActivity(userId, groupId));
  } catch (error) {
    console.error('[activity] Standalone request failed:', error);
    return NextResponse.json({
      error: error instanceof MemberRequestError ? error.message : 'Activity request failed',
      ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
    }, { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}

export async function standaloneActivityMutationRequest(request: NextRequest) {
  try {
    const userId = await signedUserId();
    let input: unknown;
    try { input = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new MemberRequestError(400, 'Expected an object');
    }
    const body = input as Record<string, unknown>;
    if (body.action === 'log_activity') {
      return NextResponse.json(await logStandaloneActivity(userId, body));
    }
    if (body.action === 'acknowledge_alert') {
      if (typeof body.group_id !== 'string' || typeof body.alert_id !== 'string') {
        throw new MemberRequestError(400, 'Missing alert scope');
      }
      return NextResponse.json(await acknowledgeStandaloneInactivityAlert(userId, body.group_id, body.alert_id));
    }
    throw new MemberRequestError(400, 'Unsupported activity action');
  } catch (error) {
    console.error('[activity] Standalone request failed:', error);
    return NextResponse.json({
      error: error instanceof MemberRequestError ? error.message : 'Activity request failed',
      ...(error instanceof MemberRequestError && error.code ? { code: error.code } : {}),
    }, { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}
