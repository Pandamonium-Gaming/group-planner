import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { standaloneGroupIconRead } from '@/server/groups/icon-route';

export async function GET(request: NextRequest) {
  if (getDataBackend() === 'postgres') return standaloneGroupIconRead(request);
  return NextResponse.json({ error: 'Group icon API is unavailable for this backend' }, { status: 501 });
}
