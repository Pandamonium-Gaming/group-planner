import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { standaloneGroupIconUpload } from '@/server/groups/icon-route';

export async function POST(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneGroupIconUpload(request);
  return NextResponse.json({ error: 'Group icon API is unavailable for this backend' }, { status: 501 });
}
