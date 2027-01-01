import { NextRequest } from 'next/server';
import { standaloneLootMutationRequest, standaloneLootReadRequest } from '@/server/groups/loot-route';

export async function GET(request: NextRequest) {
  return standaloneLootReadRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneLootMutationRequest(request);
}
