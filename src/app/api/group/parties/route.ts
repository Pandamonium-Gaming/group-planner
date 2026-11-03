import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { standalonePartyRequest } from '@/server/groups/party-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standalonePartyRequest(request);
  return NextResponse.json({ error: 'Party API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standalonePartyRequest(request, true);
  return NextResponse.json({ error: 'Party API is unavailable for this backend' }, { status: 501 });
}
