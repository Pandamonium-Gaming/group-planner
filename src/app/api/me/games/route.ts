import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getAllGames } from '@/lib/games';
import { getDataBackend } from '@/server/data/backend';
import { getPrisma } from '@/server/data/prisma';
import { getRequestUser } from '@/server/auth/request-user';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? createClient(url, key) : null;
}

export async function GET(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    if (getDataBackend() === 'postgres') {
      const rows = await getPrisma().user_games.findMany({
        where: { user_id: user.id },
        select: { game: true },
      });
      return NextResponse.json({ games: rows.map(({ game }) => game) });
    }

    const supabase = getSupabaseAdmin();
    if (!supabase) return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    const { data, error } = await supabase
      .from('user_games')
      .select('game')
      .eq('user_id', user.id);
    if (error) {
      console.error('[me/games] Failed to load tracked games:', error);
      return NextResponse.json({ error: 'Failed to load tracked games' }, { status: 500 });
    }
    return NextResponse.json({ games: (data || []).map(({ game }) => game) });
  } catch (error) {
    console.error('[me/games] Failed to load tracked games:', error);
    return NextResponse.json({ error: 'Failed to load tracked games' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !('game' in body) ||
      typeof body.game !== 'string' || !getAllGames().some(game => game.id === body.game)) {
      return NextResponse.json({ error: 'Invalid game selection' }, { status: 400 });
    }

    if (getDataBackend() === 'postgres') {
      await getPrisma().user_games.upsert({
        where: { user_id_game: { user_id: user.id, game: body.game } },
        create: { user_id: user.id, game: body.game },
        update: {},
      });
    } else {
      const supabase = getSupabaseAdmin();
      if (!supabase) return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
      const { error } = await supabase
        .from('user_games')
        .upsert({ user_id: user.id, game: body.game }, { onConflict: 'user_id,game' });
      if (error) throw error;
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[me/games] Failed to track selected game:', error);
    return NextResponse.json({ error: 'Failed to track selected game' }, { status: 500 });
  }
}
