import { NextRequest } from 'next/server';
import { standaloneSiegeRequest } from '@/server/groups/siege-route';

export async function GET(request: NextRequest) {
  return standaloneSiegeRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneSiegeRequest(request, true);
}
