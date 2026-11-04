import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import {
  standaloneCaravanMutationRequest,
  standaloneCaravanReadRequest,
} from '@/server/groups/caravan-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneCaravanReadRequest(request);
  return NextResponse.json({ error: 'Caravan API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneCaravanMutationRequest(request);
  return NextResponse.json({ error: 'Caravan API is unavailable for this backend' }, { status: 501 });
}
