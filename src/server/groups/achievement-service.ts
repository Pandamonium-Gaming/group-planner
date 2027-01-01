import { Prisma } from '@prisma/client';
import type { AchievementDefinition, ClanAchievementWithDefinition } from '@/lib/types';
import { PROFESSION_BY_ID, PROFESSIONS_BY_TIER } from '@/lib/professions';
import { getPrisma } from '@/server/data/prisma';
import { groupLock, MemberRequestError, memberId } from './member-request';

type AchievementProgress = { achievement_id: string; current_value: number; is_unlocked: boolean };
type Requirement = { id: string; requirement_type: string; requirement_value: number };

async function requireRole(tx: Prisma.TransactionClient, groupId: string, userId: string, allowed: string[]) {
  const membership = await tx.group_members.findUnique({
    where: { group_id_user_id: { group_id: groupId, user_id: userId } }, select: { role: true },
  });
  if (!membership || !allowed.includes(membership.role)) throw new MemberRequestError(403, 'Forbidden');
  return membership.role;
}

export async function readStandaloneAchievements(userId: string, rawGroupId: string) {
  const groupId = memberId(rawGroupId);
  return getPrisma().$transaction(async tx => {
    await requireRole(tx, groupId, userId, ['admin', 'officer', 'member']);
    const [definitions, groupAchievements] = await Promise.all([
      tx.achievement_definitions.findMany({ orderBy: [{ sort_order: 'asc' }, { id: 'asc' }] }),
      tx.group_achievements.findMany({ where: { group_id: groupId }, orderBy: [{ created_at: 'asc' }, { id: 'asc' }] }),
    ]);
    const saved = new Map(groupAchievements.map(row => [row.achievement_id, row]));
    const achievements: ClanAchievementWithDefinition[] = definitions.map(definition => {
      const current = saved.get(definition.id);
      return {
        id: current?.id ?? `pending-${definition.id}`,
        group_id: groupId,
        achievement_id: definition.id,
        current_value: current?.current_value ?? 0,
        is_unlocked: current?.is_unlocked ?? false,
        ...(current?.unlocked_at ? { unlocked_at: current.unlocked_at.toISOString() } : {}),
        ...(current?.first_contributor_id ? { first_contributor_id: current.first_contributor_id } : {}),
        created_at: current?.created_at?.toISOString() ?? '',
        updated_at: current?.updated_at?.toISOString() ?? '',
        definition: {
          ...definition,
          is_hidden: definition.is_hidden ?? false,
          points: definition.points ?? 10,
          sort_order: definition.sort_order ?? 0,
          created_at: definition.created_at?.toISOString() ?? '',
        } as AchievementDefinition,
      };
    });
    return { achievements };
  }, { isolationLevel: 'RepeatableRead' });
}

async function calculateAchievement(tx: Prisma.TransactionClient, groupId: string, requirementType: string): Promise<number | null> {
  switch (requirementType) {
    case 'member_count':
      return tx.group_members.count({ where: { group_id: groupId } });
    case 'siege_wins':
      return tx.siege_events.count({ where: { group_id: groupId, result: 'win' } });
    case 'bank_deposits': {
      const bank = await tx.guild_banks.findFirst({ where: { group_id: groupId }, select: { id: true } });
      return bank ? tx.bank_transactions.count({ where: { bank_id: bank.id, transaction_type: 'deposit' } }) : 0;
    }
    case 'caravan_complete':
      return tx.caravan_events.count({ where: { group_id: groupId, status: 'completed' } });
    case 'grandmaster_count': {
      const ranks = await tx.member_professions.findMany({
        where: { members: { is: { group_id: groupId } } },
        select: { member_id: true, rank: true },
      });
      return new Set(ranks.filter(row => row.rank >= 4).map(row => row.member_id).filter((id): id is string => id !== null)).size;
    }
    case 'events_hosted':
      return tx.events.count({ where: { group_id: groupId } });
    case 'weekly_active': {
      const rows = await tx.activity_log.findMany({
        where: { group_id: groupId, created_at: { gte: new Date(Date.now() - 7 * 86400000) }, user_id: { not: null } },
        select: { user_id: true }, distinct: ['user_id'],
      });
      return rows.length;
    }
    default: {
      const match = /^(gathering|processing|crafting)_(journeyman|master|grandmaster)_all$/.exec(requirementType);
      if (match || requirementType === 'jack_of_all_trades' || requirementType === 'master_of_all_trades') {
        const allRanks = await tx.member_professions.findMany({
          where: { members: { is: { group_id: groupId } } },
          select: { profession: true, rank: true },
        });
        const mastered = new Map<string, number>();
        for (const row of allRanks) {
          const profession = PROFESSION_BY_ID.get(row.profession);
          if (profession) mastered.set(row.profession, Math.max(mastered.get(row.profession) ?? 0, row.rank));
        }
        const countTier = (tier: 'gathering' | 'processing' | 'crafting', minRank: number) =>
          PROFESSIONS_BY_TIER[tier].filter(profession => (mastered.get(profession.id) ?? 0) >= minRank).length;
        const allTier = (tier: 'gathering' | 'processing' | 'crafting', minRank: number) =>
          countTier(tier, minRank) === PROFESSIONS_BY_TIER[tier].length ? 1 : 0;
        if (match) {
          const rank = match[2] === 'journeyman' ? 2 : match[2] === 'master' ? 3 : 4;
          return allTier(match[1] as 'gathering' | 'processing' | 'crafting', rank);
        }
        if (requirementType === 'jack_of_all_trades') {
          return (['gathering', 'processing', 'crafting'] as const).every(tier => allTier(tier, 4) > 0) ? 1 : 0;
        }
        return (['gathering', 'processing', 'crafting'] as const).every(tier => countTier(tier, 3) >= 3) ? 1 : 0;
      }
      return null;
    }
  }
}

async function calculateProgress(tx: Prisma.TransactionClient, groupId: string, definitions: Requirement[]) {
  const progress: AchievementProgress[] = [];
  for (const definition of definitions) {
    const currentValue = await calculateAchievement(tx, groupId, definition.requirement_type);
    if (currentValue === null) {
      console.warn(`[achievements] Unsupported requirement type: ${definition.requirement_type}`);
      continue;
    }
    progress.push({
      achievement_id: definition.id,
      current_value: currentValue,
      is_unlocked: currentValue >= definition.requirement_value,
    });
  }
  return progress;
}

async function saveCalculatedProgress(tx: Prisma.TransactionClient, groupId: string) {
  const definitions = await tx.achievement_definitions.findMany({
    select: { id: true, requirement_type: true, requirement_value: true },
    orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
  });
  const progress = await calculateProgress(tx, groupId, definitions);
  const now = new Date();
  for (const achievement of progress) {
    await tx.group_achievements.upsert({
      where: { group_id_achievement_id: { group_id: groupId, achievement_id: achievement.achievement_id } },
      create: { group_id: groupId, achievement_id: achievement.achievement_id, current_value: achievement.current_value,
        is_unlocked: achievement.is_unlocked, unlocked_at: achievement.is_unlocked ? now : null, updated_at: now },
      update: { current_value: achievement.current_value, is_unlocked: achievement.is_unlocked,
        unlocked_at: achievement.is_unlocked ? now : null, updated_at: now },
    });
  }
  return progress;
}

export async function syncStandaloneAchievements(userId: string, rawGroupId: string) {
  const groupId = memberId(rawGroupId);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    await requireRole(tx, groupId, userId, ['admin', 'officer']);
    const progress = await saveCalculatedProgress(tx, groupId);
    return { success: true, updated: progress.length, achievements: progress };
  }, { timeout: 15000 });
}

export async function syncStandaloneAchievementGroup(rawGroupId: string) {
  const groupId = memberId(rawGroupId);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, null);
    return (await saveCalculatedProgress(tx, groupId)).length;
  }, { timeout: 15000 });
}

export async function runStandaloneAchievementMaintenance() {
  const db = getPrisma();
  const groups = await db.groups.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  let achievementsUpdated = 0;
  for (const group of groups) {
    achievementsUpdated += await syncStandaloneAchievementGroup(group.id);
  }
  return { success: true, clans: groups.length, achievementsUpdated };
}

export async function updateStandaloneAchievementProgress(userId: string, rawGroupId: string, rawAchievementId: string, value: unknown) {
  const groupId = memberId(rawGroupId);
  const achievementId = memberId(rawAchievementId);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) {
    throw new MemberRequestError(400, 'Invalid achievement progress');
  }
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    await requireRole(tx, groupId, userId, ['admin', 'officer']);
    const definition = await tx.achievement_definitions.findUnique({ where: { id: achievementId } });
    if (!definition) throw new MemberRequestError(404, 'Achievement not found');
    const unlocked = value >= definition.requirement_value;
    const now = new Date();
    await tx.group_achievements.upsert({
      where: { group_id_achievement_id: { group_id: groupId, achievement_id: achievementId } },
      create: { group_id: groupId, achievement_id: achievementId, current_value: value, is_unlocked: unlocked,
        unlocked_at: unlocked ? now : null, first_contributor_id: unlocked ? userId : null, updated_at: now },
      update: { current_value: value, is_unlocked: unlocked, unlocked_at: unlocked ? now : null,
        first_contributor_id: unlocked ? userId : null, updated_at: now },
    });
    return { success: true };
  });
}
