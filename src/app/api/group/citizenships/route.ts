import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import {
  standaloneCitizenshipMutationRequest,
  standaloneCitizenshipReadRequest,
} from '@/server/groups/citizenship-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneCitizenshipReadRequest(request);
  return NextResponse.json({ error: 'Citizenship API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneCitizenshipMutationRequest(request);
  return NextResponse.json({ error: 'Citizenship API is unavailable for this backend' }, { status: 501 });
}
