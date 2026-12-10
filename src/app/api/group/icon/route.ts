import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { legacyGroupIconUpload, standaloneGroupIconUpload } from '@/server/groups/icon-route';

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneGroupIconUpload(request);
  return legacyGroupIconUpload(request);
}
