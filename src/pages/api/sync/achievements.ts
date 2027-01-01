// /api/sync/achievements
// This API route is triggered by the Vercel cron job to sync achievements in the background.
import type { NextApiRequest, NextApiResponse } from 'next';
import { timingSafeEqual } from 'node:crypto';

import { getDataBackend } from '@/server/data/backend';
import { runStandaloneAchievementMaintenance } from '@/server/groups/achievement-service';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (getDataBackend() === 'postgres') {
    if (process.env.STANDALONE_ACHIEVEMENT_SYNC_ENABLED !== 'true' || !process.env.CRON_SECRET) {
      console.warn('[achievements] Standalone sync is disabled or not configured');
      return res.status(503).json({ success: false, error: 'Standalone achievement sync is disabled or not configured' });
    }
    const supplied = Buffer.from(typeof req.headers.authorization === 'string' ? req.headers.authorization : '');
    const expected = Buffer.from(`Bearer ${process.env.CRON_SECRET}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    try {
      const result = await runStandaloneAchievementMaintenance();
      return res.status(200).json(result);
    } catch (error) {
      console.error('[achievements] Standalone sync failed:', error);
      return res.status(500).json({ success: false, error: 'Achievement sync failed' });
    }
  }

  try {
    const [{ default: supabaseAdmin }, { syncGroupAchievements }] = await Promise.all([
      import('@/lib/supabaseAdmin'),
      import('@/lib/achievementsSync'),
    ]);
    // Get all clans
    const { data: clans, error } = await supabaseAdmin
      .from('groups')
      .select('id, name');
    if (error) throw error;
    if (!clans) throw new Error('No clans found');

    let totalUpdated = 0;
    for (const clan of clans) {
      const updated = await syncGroupAchievements(clan.id);
      totalUpdated += updated;
    }

    res.status(200).json({ success: true, clans: clans.length, achievementsUpdated: totalUpdated });
  } catch (error) {
    console.error('Achievements sync job failed:', error);
    res.status(500).json({ success: false, error: (error as Error).message });
  }
}
