import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import {
  standaloneAllianceMutationRequest,
  standaloneAllianceReadRequest,
} from '@/server/groups/alliance-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneAllianceReadRequest(request);
  return NextResponse.json({ error: 'Alliance API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneAllianceMutationRequest(request);
  return NextResponse.json({ error: 'Alliance API is unavailable for this backend' }, { status: 501 });
}
