import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { standaloneSiegeRequest } from '@/server/groups/siege-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneSiegeRequest(request);
  return NextResponse.json({ error: 'Siege API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneSiegeRequest(request, true);
  return NextResponse.json({ error: 'Siege API is unavailable for this backend' }, { status: 501 });
}
