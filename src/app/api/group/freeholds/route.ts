import { NextRequest } from 'next/server';
import {
  standaloneFreeholdMutationRequest,
  standaloneFreeholdReadRequest,
} from '@/server/groups/freehold-route';

export async function GET(request: NextRequest) {
  return standaloneFreeholdReadRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneFreeholdMutationRequest(request);
}
