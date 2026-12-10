import type { Prisma, activity_type as PrismaActivityType } from '@prisma/client';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import type { ActivityType } from '@/lib/types';
import { MemberRequestError, memberId } from './member-request';

const activityTypes = new Set<ActivityType>([
  'login', 'event_signup', 'event_attend', 'siege_participate', 'caravan_escort',
  'bank_deposit', 'loot_received', 'dkp_earned', 'character_update', 'profession_update',
]);

async function groupAccess(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!snapshot || snapshot.role === 'pending') throw new MemberRequestError(403, 'Forbidden');
  return snapshot;
}

export async function readStandaloneActivity(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  return getPrisma().$transaction(async tx => {
    const snapshot = await groupAccess(tx, userId, groupId);
    const isOfficer = snapshot.role === 'admin' || snapshot.role === 'officer';
    const [summaries, alerts] = await Promise.all([
      tx.member_activity_summary.findMany({
        where: { group_id: groupId, ...(!isOfficer ? { user_id: userId } : {}) },
        include: { users: { select: { display_name: true } } },
        orderBy: [{ total_activities_30d: 'desc' }, { user_id: 'asc' }],
      }),
      isOfficer
        ? tx.inactivity_alerts.findMany({
          where: { group_id: groupId, is_acknowledged: false },
          include: { users_inactivity_alerts_user_idTousers: { select: { display_name: true } } },
          orderBy: [{ days_inactive: 'desc' }, { id: 'asc' }],
        })
        : Promise.resolve([]),
    ]);
    return {
      summaries: summaries.map(({ users, ...summary }) => ({ ...summary, user: users })),
      alerts: alerts.map(({ users_inactivity_alerts_user_idTousers: user, ...alert }) => ({ ...alert, user })),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function logStandaloneActivity(userId: string, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MemberRequestError(400, 'Expected an object');
  }
  const body = input as Record<string, unknown>;
  const groupId = memberId(body.group_id);
  if (typeof body.activity_type !== 'string' || !activityTypes.has(body.activity_type as ActivityType)) {
    throw new MemberRequestError(400, 'Invalid activity type');
  }
  if (body.description !== undefined && body.description !== null
    && (typeof body.description !== 'string' || body.description.length > 2000 || body.description.includes('\0'))) {
    throw new MemberRequestError(400, 'Invalid activity description');
  }
  const characterId = body.character_id === undefined || body.character_id === null
    ? null : memberId(body.character_id);

  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupAccess(tx, userId, groupId);
    if (characterId) {
      const character = await tx.members.findFirst({
        where: { id: characterId, group_id: groupId, user_id: userId },
        select: { id: true },
      });
      if (!character) throw new MemberRequestError(404, 'Character not found for this user in the group');
    }
    return tx.activity_log.create({
      data: {
        group_id: groupId,
        user_id: userId,
        character_id: characterId,
        activity_type: body.activity_type as PrismaActivityType,
        description: typeof body.description === 'string' ? body.description.trim() || null : null,
      },
    });
  });
}

export async function acknowledgeStandaloneInactivityAlert(userId: string, groupIdInput: string, alertIdInput: string) {
  const groupId = memberId(groupIdInput);
  const alertId = memberId(alertIdInput);
  const database = getPrisma();
  return database.$transaction(async tx => {
    const snapshot = await groupAccess(tx, userId, groupId);
    if (snapshot.role !== 'admin' && snapshot.role !== 'officer') {
      throw new MemberRequestError(403, 'Forbidden');
    }
    const alert = await tx.inactivity_alerts.findFirst({ where: { id: alertId, group_id: groupId } });
    if (!alert) throw new MemberRequestError(404, 'Inactivity alert not found');
    return tx.inactivity_alerts.update({
      where: { id: alert.id },
      data: { is_acknowledged: true, acknowledged_by: userId, acknowledged_at: new Date() },
    });
  });
}
