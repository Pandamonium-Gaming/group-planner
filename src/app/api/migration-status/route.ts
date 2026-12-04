import { NextRequest, NextResponse } from 'next/server';
import migrationFiles from '@/migration_files.json';
import prismaMigrationFiles from '@/prisma_migration_files.json';
import { createClient } from '@supabase/supabase-js';
import { getRequestUser } from '@/server/auth/request-user';
import { getDataBackend } from '@/server/data/backend';
import { getPrisma } from '@/server/data/prisma';

export async function GET(request: NextRequest) {
  const user = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  if (getDataBackend() === 'postgres') {
    try {
      const db = getPrisma();
      const adminMembership = await db.group_members.findFirst({
        where: { user_id: user.id, OR: [{ role: 'admin' }, { is_creator: true }] },
        select: { id: true },
      });
      if (!adminMembership) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

      const appliedRows = await db.$queryRaw<{ migration_name: string }[]>`
        SELECT migration_name FROM public._prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      `;
      const applied = new Set(appliedRows.map(row => row.migration_name));
      const unapplied = prismaMigrationFiles.filter(filename => !applied.has(filename));
      return NextResponse.json({ unapplied });
    } catch (error) {
      console.error('[migration-status] Standalone lookup failed:', error);
      return NextResponse.json({ error: 'Failed to load migration status' }, { status: 500 });
    }
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    console.error('[migration-status] Supabase service credentials are not configured');
    return NextResponse.json({ error: 'Server missing Supabase service credentials' }, { status: 500 });
  }

  try {
    const supabase = createClient(url, serviceRoleKey);
    const candidateUserIds = new Set([user.id]);
    if (user.discordId) {
      const { data: linkedUsers, error: linkedUsersError } = await supabase
        .from('users')
        .select('id')
        .eq('discord_id', user.discordId);
      if (linkedUsersError) throw linkedUsersError;
      (linkedUsers || []).forEach((linkedUser: { id: string | null }) => {
        if (linkedUser.id) candidateUserIds.add(linkedUser.id);
      });
    }

    const { data: adminMembership, error: membershipError } = await supabase
      .from('group_members')
      .select('id')
      .in('user_id', Array.from(candidateUserIds))
      .or('role.eq.admin,is_creator.eq.true')
      .limit(1);
    if (membershipError) throw membershipError;
    if (!adminMembership?.length) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { data, error } = await supabase
      .from('migration_history')
      .select('filename');
    if (error) throw error;

    const applied = new Set((data || []).map((row: { filename: string }) => row.filename));
    const unapplied = (migrationFiles as string[]).filter(filename => !applied.has(filename));
    return NextResponse.json({ unapplied });
  } catch (error) {
    console.error('[migration-status] Supabase lookup failed:', error);
    return NextResponse.json({ error: 'Failed to load migration status' }, { status: 500 });
  }
}
