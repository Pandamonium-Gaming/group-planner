import { NextRequest } from 'next/server';
import {
  standaloneCitizenshipMutationRequest,
  standaloneCitizenshipReadRequest,
} from '@/server/groups/citizenship-route';

export async function GET(request: NextRequest) {
  return standaloneCitizenshipReadRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneCitizenshipMutationRequest(request);
}
