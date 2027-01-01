import { NextRequest, NextResponse } from 'next/server';
import { getSessionSnapshot } from '@/server/auth/session-service';
import { getRequestUser } from '@/server/auth/request-user';

export async function GET(request: NextRequest) {
  const session = await getSessionSnapshot();
  const requestUser = session.userId ? null : await getRequestUser(request);
  const userId = session.userId ?? requestUser?.id ?? null;

  return NextResponse.json({
    stack: session.stack,
    authenticated: !!userId,
    user: userId
      ? {
          id: userId,
          discordId: session.discordId ?? requestUser?.discordId ?? null,
          displayName: session.displayName ?? requestUser?.displayName ?? null,
        }
      : null,
  }, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}