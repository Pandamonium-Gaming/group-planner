import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import {
  standaloneFreeholdMutationRequest,
  standaloneFreeholdReadRequest,
} from '@/server/groups/freehold-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneFreeholdReadRequest(request);
  return NextResponse.json({ error: 'Freehold API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneFreeholdMutationRequest(request);
  return NextResponse.json({ error: 'Freehold API is unavailable for this backend' }, { status: 501 });
}
