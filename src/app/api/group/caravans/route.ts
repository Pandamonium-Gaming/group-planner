import { NextRequest } from 'next/server';
import {
  standaloneCaravanMutationRequest,
  standaloneCaravanReadRequest,
} from '@/server/groups/caravan-route';

export async function GET(request: NextRequest) {
  return standaloneCaravanReadRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneCaravanMutationRequest(request);
}
