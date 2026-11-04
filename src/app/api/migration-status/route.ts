import { NextRequest, NextResponse } from 'next/server';
import migrationFiles from '@/migration_files.json';
import { createClient } from '@supabase/supabase-js';
import { auth } from '@/auth';
import { getDataBackend } from '@/server/data/backend';
import { getPrisma } from '@/server/data/prisma';

export async function GET(_request: NextRequest) {
  if (getDataBackend() === 'postgres') {
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    try {
      const db = getPrisma();
      const adminMembership = await db.group_members.findFirst({
        where: { user_id: userId, OR: [{ role: 'admin' }, { is_creator: true }] },
        select: { id: true },
      });
      if (!adminMembership) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

      const appliedRows = await db.migration_history.findMany({ select: { filename: true } });
      const applied = new Set(appliedRows.map(row => row.filename));
      const unapplied = (migrationFiles as string[]).filter(filename => !applied.has(filename));
      return NextResponse.json({ unapplied });
    } catch (error) {
      console.error('[migration-status] Standalone lookup failed:', error);
      return NextResponse.json({ error: 'Failed to load migration status' }, { status: 500 });
    }
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co',
    process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key'
  );
  // Get applied migrations from DB
  const { data, error } = await supabase
    .from('migration_history')
    .select('filename');

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const applied = new Set((data || []).map((row: { filename: string }) => row.filename));
  const unapplied = (migrationFiles as string[]).filter(f => !applied.has(f));

  return NextResponse.json({ unapplied });
}
