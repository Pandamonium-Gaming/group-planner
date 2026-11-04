import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import {
  standaloneGuildBankMutationRequest,
  standaloneGuildBankReadRequest,
} from '@/server/groups/guild-bank-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneGuildBankReadRequest(request);
  return NextResponse.json({ error: 'Guild bank API is unavailable for this backend' }, { status: 501 });
}

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneGuildBankMutationRequest(request);
  return NextResponse.json({ error: 'Guild bank API is unavailable for this backend' }, { status: 501 });
}
