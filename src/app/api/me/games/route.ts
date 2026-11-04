import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getAllGames } from '@/lib/games';
import { getDataBackend } from '@/server/data/backend';
import { getPrisma } from '@/server/data/prisma';

export async function POST(request: NextRequest) {
  try {
    const userId = (await auth())?.user?.id;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (getDataBackend() !== 'postgres') {
      return NextResponse.json({ error: 'Game tracking requires the PostgreSQL backend' }, { status: 503 });
    }

    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !('game' in body) ||
      typeof body.game !== 'string' || !getAllGames().some(game => game.id === body.game)) {
      return NextResponse.json({ error: 'Invalid game selection' }, { status: 400 });
    }

    await getPrisma().user_games.upsert({
      where: { user_id_game: { user_id: userId, game: body.game } },
      create: { user_id: userId, game: body.game },
      update: {},
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[me/games] Failed to track selected game:', error);
    return NextResponse.json({ error: 'Failed to track selected game' }, { status: 500 });
  }
}
