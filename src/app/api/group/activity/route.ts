import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { standaloneActivityMutationRequest, standaloneActivityReadRequest } from '@/server/groups/activity-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneActivityReadRequest(request);
  return NextResponse.json({ error: 'Activity API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneActivityMutationRequest(request);
  return NextResponse.json({ error: 'Activity API is unavailable for this backend' }, { status: 501 });
}
