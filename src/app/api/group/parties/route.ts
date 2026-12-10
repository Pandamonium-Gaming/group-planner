import { NextRequest } from 'next/server';
import { standalonePartyRequest } from '@/server/groups/party-route';

export async function GET(request: NextRequest) {
  return standalonePartyRequest(request);
}

export async function POST(request: NextRequest) {
  return standalonePartyRequest(request, true);
}
