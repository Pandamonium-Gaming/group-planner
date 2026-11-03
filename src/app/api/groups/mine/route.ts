import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/data/backend';
import { listStandaloneUserGroups } from '@/server/groups/group-repository';

export async function GET() {
  try {
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (getDataBackend() !== 'postgres') {
      return NextResponse.json({ error: 'User group listing requires the PostgreSQL backend' }, { status: 503 });
    }
    return NextResponse.json({ groups: await listStandaloneUserGroups(userId) });
  } catch (error) {
    console.error('[groups/mine] Standalone user group listing failed:', error);
    return NextResponse.json({ error: 'Failed to load user groups' }, { status: 500 });
  }
}
