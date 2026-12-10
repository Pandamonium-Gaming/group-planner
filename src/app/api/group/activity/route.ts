import { NextRequest, NextResponse } from 'next/server';
import { standaloneActivityMutationRequest, standaloneActivityReadRequest } from '@/server/groups/activity-route';

export async function GET(request: NextRequest) {
  return standaloneActivityReadRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneActivityMutationRequest(request);
}
