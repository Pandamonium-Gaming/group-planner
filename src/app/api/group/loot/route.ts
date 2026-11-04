import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { standaloneLootMutationRequest, standaloneLootReadRequest } from '@/server/groups/loot-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneLootReadRequest(request);
  return NextResponse.json({ error: 'Loot API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneLootMutationRequest(request);
  return NextResponse.json({ error: 'Loot API is unavailable for this backend' }, { status: 501 });
}
