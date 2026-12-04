import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { getDataBackend } from '@/server/data/backend';
import { MemberRequestError } from '@/server/groups/member-request';
import { readStandaloneAchievements, syncStandaloneAchievements, updateStandaloneAchievementProgress } from '@/server/groups/achievement-service';
import { getRequestUser } from '@/server/auth/request-user';

// Supabase client with service role for accurate counts
function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key);
}

async function getSupabaseUserIds(user: NonNullable<Awaited<ReturnType<typeof getRequestUser>>>) {
  const userIds = new Set([user.id]);
  if (getDataBackend() === 'supabase' && user.discordId) {
    const { data, error } = await getSupabaseAdmin()
      .from('users')
      .select('id')
      .eq('discord_id', user.discordId);
    if (error) throw new Error(`Failed to resolve linked achievement accounts: ${error.message}`);
    for (const linkedUser of data || []) {
      if (linkedUser.id) userIds.add(linkedUser.id);
    }
  }
  return [...userIds];
}

async function requireSupabaseGroupRole(groupId: string, userIds: string[], allowedRoles: string[]) {
  const { data, error } = await getSupabaseAdmin()
    .from('group_members')
    .select('user_id, role')
    .eq('group_id', groupId)
    .in('user_id', userIds);
  if (error) throw new Error(`Failed to check achievement permissions: ${error.message}`);
  const membership = (data || []).find(row => allowedRoles.includes(row.role));
  if (!membership) throw new MemberRequestError(403, 'Forbidden');
  return membership.user_id as string;
}

export async function GET(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const groupId = request.nextUrl.searchParams.get('group_id') ?? '';
    if (getDataBackend() === 'postgres') {
      return NextResponse.json(await readStandaloneAchievements(user.id, groupId));
    }

    if (!groupId) throw new MemberRequestError(400, 'Missing group_id');
    const userIds = await getSupabaseUserIds(user);
    await requireSupabaseGroupRole(groupId, userIds, ['admin', 'officer', 'member']);
    const supabase = getSupabaseAdmin();
    const [{ data: definitions, error: definitionsError }, { data: savedAchievements, error: achievementsError }] = await Promise.all([
      supabase.from('achievement_definitions').select('*').order('sort_order', { ascending: true }).order('id', { ascending: true }),
      supabase.from('group_achievements').select('*').eq('group_id', groupId).order('created_at', { ascending: true }).order('id', { ascending: true }),
    ]);
    if (definitionsError) throw new Error(`Failed to load achievement definitions: ${definitionsError.message}`);
    if (achievementsError) throw new Error(`Failed to load group achievements: ${achievementsError.message}`);
    const savedByDefinition = new Map((savedAchievements || []).map(row => [row.achievement_id, row]));
    const achievements = (definitions || []).map(definition => {
      const saved = savedByDefinition.get(definition.id);
      return {
        ...(saved || {
          id: `pending-${definition.id}`,
          group_id: groupId,
          achievement_id: definition.id,
          current_value: 0,
          is_unlocked: false,
          created_at: '',
          updated_at: '',
        }),
        definition,
      };
    });
    return NextResponse.json({ achievements });
  } catch (error) {
    console.error('[achievements] Standalone read failed:', error);
    return NextResponse.json({ error: error instanceof MemberRequestError ? error.message : 'Failed to load achievements' },
      { status: error instanceof MemberRequestError ? error.status : 500 });
  }
}

interface AchievementProgress {
  achievement_id: string;
  current_value: number;
  is_unlocked: boolean;
}

async function calculateAchievementProgress(
  groupId: string
): Promise<AchievementProgress[]> {
  try {
    // Helper function to check profession mastery
    async function checkProfessionMastery(
      tier: 'gathering' | 'processing' | 'crafting',
      minRank: number,
      countAll: boolean = false
    ): Promise<number> {
      const { data: characters } = await getSupabaseAdmin()
        .from('characters')
        .select('id, professions')
        .eq('group_id', groupId);

      if (!characters || characters.length === 0) return 0;

      // Define skills for each tier
      const tierSkills: Record<string, string[]> = {
        gathering: ['mining', 'lumberjacking', 'herbalism', 'fishing', 'hunting'],
        processing: ['metalworking', 'lumber_milling', 'stonemasonry', 'weaving', 'tanning', 'alchemy', 'farming', 'animal_husbandry', 'cooking'],
        crafting: ['weapon_smithing', 'armor_smithing', 'leatherworking', 'tailoring', 'jewelcrafting', 'carpentry', 'arcane_engineering', 'scribe'],
      };

      const requiredSkills = tierSkills[tier] || [];
      const skillMastery: Record<string, boolean> = {};

      // Initialize all skills as unmet
      requiredSkills.forEach(skill => {
        skillMastery[skill] = false;
      });

      // Check each character's professions
      for (const char of characters) {
        if (!char.professions) continue;

        const profs = typeof char.professions === 'string' 
          ? JSON.parse(char.professions)
          : char.professions;

        if (Array.isArray(profs)) {
          for (const prof of profs) {
            const profId = typeof prof === 'string' ? prof : prof.id;
            const profRank = typeof prof === 'string' ? 1 : (prof.rank || 1);

            // Check if this profession matches one we need
            if (requiredSkills.includes(profId) && profRank >= minRank) {
              skillMastery[profId] = true;
            }
          }
        }
      }

      // If countAll is true, return count of mastered skills; otherwise check if all are mastered
      if (countAll) {
        return Object.values(skillMastery).filter(v => v).length;
      } else {
        const allMastered = Object.values(skillMastery).every(v => v);
        return allMastered ? 1 : 0;
      }
    }

    // Define all achievement calculations indexed by requirement_type
    const calculations: Record<string, () => Promise<number>> = {
      // Milestone achievements - based on member count
      'member_count': async () => {
        const { count } = await getSupabaseAdmin()
          .from('group_members')
          .select('id', { count: 'exact', head: true })
          .eq('group_id', groupId);
        return count || 0;
      },

      // PvP achievements - based on siege wins
      'siege_wins': async () => {
        const { data: sieges } = await getSupabaseAdmin()
          .from('siege_events')
          .select('id')
          .eq('group_id', groupId)
          .eq('result', 'win');
        return sieges?.length || 0;
      },

      // Economy achievements
      'bank_deposits': async () => {
        // First get the bank for this clan
        const { data: bank } = await getSupabaseAdmin()
          .from('guild_banks')
          .select('id')
          .eq('group_id', groupId)
          .eq('game_slug', 'aoc')
          .single();

        if (!bank) {
          return 0;
        }

        const { count } = await getSupabaseAdmin()
          .from('bank_transactions')
          .select('id', { count: 'exact', head: true })
          .eq('bank_id', bank.id)
          .eq('transaction_type', 'deposit');
        return count || 0;
      },

      'caravan_complete': async () => {
        const { count } = await getSupabaseAdmin()
          .from('caravans')
          .select('id', { count: 'exact', head: true })
          .eq('group_id', groupId)
          .eq('status', 'completed');
        return count || 0;
      },

      'grandmaster_count': async () => {
        // Get grandmaster count from characters with grandmaster professions
        const { data: characters } = await getSupabaseAdmin()
          .from('characters')
          .select('id, professions')
          .eq('group_id', groupId);

        const grandmasters = new Set<string>();
        for (const char of characters || []) {
          if (char.professions) {
            const profs = typeof char.professions === 'string' 
              ? JSON.parse(char.professions)
              : char.professions;
            if (Array.isArray(profs)) {
              for (const prof of profs) {
                const profName = typeof prof === 'string' ? prof : prof.name;
                if (profName?.toLowerCase().includes('grandmaster')) {
                  grandmasters.add(char.id);
                }
              }
            }
          }
        }
        return grandmasters.size;
      },

      // Community achievements
      'events_hosted': async () => {
        const { count } = await getSupabaseAdmin()
          .from('events')
          .select('id', { count: 'exact', head: true })
          .eq('group_id', groupId);
        return count || 0;
      },

      'weekly_active': async () => {
        const oneWeekAgo = new Date();
        oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

        const { data: activities } = await getSupabaseAdmin()
          .from('activity_log')
          .select('user_id')
          .eq('group_id', groupId)
          .gte('created_at', oneWeekAgo.toISOString());

        const uniqueUsers = new Set(activities?.map(a => a.user_id) || []);
        return uniqueUsers.size;
      },

      // Gathering profession mastery
      'gathering_journeyman_all': async () => {
        const _gatheringSkills = ['mining', 'lumberjacking', 'herbalism', 'fishing', 'hunting'];
        return await checkProfessionMastery('gathering', 2); // Journeyman = rank 2
      },

      'gathering_master_all': async () => {
        return await checkProfessionMastery('gathering', 3); // Master = rank 3
      },

      'gathering_grandmaster_all': async () => {
        return await checkProfessionMastery('gathering', 4); // Grandmaster = rank 4
      },

      // Processing profession mastery
      'processing_journeyman_all': async () => {
        return await checkProfessionMastery('processing', 2);
      },

      'processing_master_all': async () => {
        return await checkProfessionMastery('processing', 3);
      },

      'processing_grandmaster_all': async () => {
        return await checkProfessionMastery('processing', 4);
      },

      // Crafting profession mastery
      'crafting_journeyman_all': async () => {
        return await checkProfessionMastery('crafting', 2);
      },

      'crafting_master_all': async () => {
        return await checkProfessionMastery('crafting', 3);
      },

      'crafting_grandmaster_all': async () => {
        return await checkProfessionMastery('crafting', 4);
      },

      // Special achievements
      'jack_of_all_trades': async () => {
        // Check if at least one GM from each tier
        const gatheringGM = await checkProfessionMastery('gathering', 4);
        const processingGM = await checkProfessionMastery('processing', 4);
        const craftingGM = await checkProfessionMastery('crafting', 4);
        
        return (gatheringGM > 0 && processingGM > 0 && craftingGM > 0) ? 1 : 0;
      },

      'master_of_all_trades': async () => {
        // Check if at least 3 Master+ from each tier
        const gatheringMasters = await checkProfessionMastery('gathering', 3, true);
        const processingMasters = await checkProfessionMastery('processing', 3, true);
        const craftingMasters = await checkProfessionMastery('crafting', 3, true);
        
        return (gatheringMasters >= 3 && processingMasters >= 3 && craftingMasters >= 3) ? 1 : 0;
      },
    };

    // Fetch all definitions
    const { data: definitions } = await getSupabaseAdmin()
      .from('achievement_definitions')
      .select('id, requirement_type, requirement_value');

    if (!definitions) return [];

    const progress: AchievementProgress[] = [];

    for (const def of definitions) {
      const calculation = calculations[def.requirement_type];

      if (!calculation) {
        console.warn(`No calculation found for requirement_type: ${def.requirement_type}`);
        continue;
      }

      try {
        const currentValue = await calculation();
        const isUnlocked = currentValue >= def.requirement_value;

        progress.push({
          achievement_id: def.id,
          current_value: currentValue,
          is_unlocked: isUnlocked,
        });
      } catch (err) {
        console.error(`Error calculating ${def.requirement_type}:`, err);
      }
    }

    return progress;
  } catch (error) {
    console.error('Error calculating achievements:', error);
    throw error;
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    let payload: unknown;
    try { payload = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new MemberRequestError(400, 'Expected an object');
    const body = payload as Record<string, unknown>;
    const rawGroupId = body.group_id ?? body.clanId;
    if (typeof rawGroupId !== 'string' || !rawGroupId) throw new MemberRequestError(400, 'Missing group_id');

    if (getDataBackend() === 'postgres') {
      if (!body.action || body.action === 'sync') {
        return NextResponse.json(await syncStandaloneAchievements(user.id, rawGroupId));
      }
      if (body.action === 'update_progress') {
        return NextResponse.json(await updateStandaloneAchievementProgress(user.id, rawGroupId,
          typeof body.achievement_id === 'string' ? body.achievement_id : '', body.value));
      }
      throw new MemberRequestError(400, 'Unsupported achievement action');
    }

    const userIds = await getSupabaseUserIds(user);
    const authorizedUserId = await requireSupabaseGroupRole(rawGroupId, userIds, ['admin', 'officer']);
    if (body.action === 'update_progress') {
      const achievementId = typeof body.achievement_id === 'string' ? body.achievement_id : '';
      const value = body.value;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) {
        throw new MemberRequestError(400, 'Invalid achievement progress');
      }
      const supabase = getSupabaseAdmin();
      const { data: definition, error: definitionError } = await supabase
        .from('achievement_definitions').select('requirement_value').eq('id', achievementId).maybeSingle();
      if (definitionError) throw new Error(`Failed to load achievement definition: ${definitionError.message}`);
      if (!definition) throw new MemberRequestError(404, 'Achievement not found');
      const unlocked = value >= definition.requirement_value;
      const { error } = await supabase.from('group_achievements').upsert({
        group_id: rawGroupId,
        achievement_id: achievementId,
        current_value: value,
        is_unlocked: unlocked,
        unlocked_at: unlocked ? new Date().toISOString() : null,
        first_contributor_id: unlocked ? authorizedUserId : null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'group_id,achievement_id' });
      if (error) throw new Error(`Failed to update achievement progress: ${error.message}`);
      return NextResponse.json({ success: true });
    }

    if (body.action && body.action !== 'sync') throw new MemberRequestError(400, 'Unsupported achievement action');

    // Calculate achievement progress
    const progress = await calculateAchievementProgress(rawGroupId);

    // Upsert achievements with calculated values
    for (const achievement of progress) {
      const { error: upsertError } = await getSupabaseAdmin()
        .from('group_achievements')
        .upsert(
          {
            group_id: rawGroupId,
            achievement_id: achievement.achievement_id,
            current_value: achievement.current_value,
            is_unlocked: achievement.is_unlocked,
            unlocked_at: achievement.is_unlocked 
              ? new Date().toISOString() 
              : null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'group_id,achievement_id' }
        );

      if (upsertError) {
        throw new Error(`Failed to save achievement progress: ${upsertError.message}`);
      }
    }

    return NextResponse.json({
      success: true,
      updated: progress.length,
      achievements: progress,
    });
  } catch (error) {
    console.error('[achievements] Mutation failed:', error);
    return NextResponse.json(
      { error: error instanceof MemberRequestError ? error.message : 'Achievement update failed' },
      { status: error instanceof MemberRequestError ? error.status : 500 }
    );
  }
}
