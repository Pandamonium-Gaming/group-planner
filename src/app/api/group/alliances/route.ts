import { NextRequest } from 'next/server';
import {
  standaloneAllianceMutationRequest,
  standaloneAllianceReadRequest,
} from '@/server/groups/alliance-route';

export async function GET(request: NextRequest) {
  return standaloneAllianceReadRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneAllianceMutationRequest(request);
}
