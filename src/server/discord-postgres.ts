import { getPrisma } from '@/server/data/prisma';
import { MemberRequestError } from '@/server/groups/member-request';
import type { Announcement, Event } from '@/lib/events';
import type { DiscordWebhookPayload, WebhookContext } from '@/lib/discord';
import { attemptDiscordWebhook } from '@/server/discord-delivery';

export async function readStandaloneDiscordGroup(groupId: string) {
  return getPrisma().groups.findUnique({ where: { id: groupId } });
}

export async function readStandaloneEventNotificationSubject(id: string, announcement: boolean) {
  const database = getPrisma();
  if (announcement) {
    const row = await database.announcements.findUnique({ where: { id } });
    if (!row) return null;
    const value: Announcement = {
      id: row.id,
      group_id: row.group_id,
      created_by: row.created_by,
      title: row.title,
      content: row.content,
      is_pinned: row.is_pinned ?? false,
      created_at: row.created_at?.toISOString() ?? '',
      updated_at: row.updated_at?.toISOString() ?? '',
    };
    return { kind: 'announcement' as const, value };
  }

  const row = await database.events.findUnique({ where: { id } });
  if (!row) return null;
  const value: Event = {
    id: row.id,
    game_slug: row.game_slug,
    group_id: row.group_id,
    created_by: row.created_by,
    title: row.title,
    description: row.description,
    event_type: row.event_type ?? 'other',
    starts_at: row.starts_at.toISOString(),
    ends_at: row.ends_at?.toISOString() ?? null,
    location: row.location,
    max_attendees: row.max_attendees,
    tanks_min: row.tanks_min ?? 0,
    clerics_min: row.clerics_min ?? 0,
    bards_min: row.bards_min ?? 0,
    ranged_dps_min: row.ranged_dps_min ?? 0,
    melee_dps_min: row.melee_dps_min ?? 0,
    tanks_max: row.tanks_max,
    clerics_max: row.clerics_max,
    bards_max: row.bards_max,
    ranged_dps_max: row.ranged_dps_max,
    melee_dps_max: row.melee_dps_max,
    allow_combined_dps: row.allow_combined_dps ?? false,
    combined_dps_max: row.combined_dps_max,
    ror_tanks_min: row.ror_tanks_min ?? 0,
    ror_tanks_max: row.ror_tanks_max,
    ror_healers_min: row.ror_healers_min ?? 0,
    ror_healers_max: row.ror_healers_max,
    ror_dps_min: row.ror_dps_min ?? 0,
    ror_dps_max: row.ror_dps_max,
    is_public: row.is_public ?? false,
    allow_allied_signups: row.allow_allied_signups ?? true,
    is_cancelled: row.is_cancelled ?? false,
    created_at: row.created_at?.toISOString() ?? row.starts_at.toISOString(),
    updated_at: row.updated_at?.toISOString() ?? row.starts_at.toISOString(),
  };
  return { kind: 'event' as const, value };
}

export async function readStandaloneWebhookLogs(userId: string, groupId: string, page: number) {
  const database = getPrisma();
  const membership = await database.group_members.findFirst({
    where: { group_id: groupId, user_id: userId },
    select: { role: true },
  });
  if (membership?.role !== 'admin') throw new MemberRequestError(403, 'Forbidden');
  const rows = await database.discord_webhook_logs.findMany({
    where: { group_id: groupId },
    select: {
      id: true, game_slug: true, kind: true, subject_id: true, actor_id: true,
      status: true, http_status: true, error: true, created_at: true,
    },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    skip: page * 50,
    take: 51,
  });
  return { logs: rows.slice(0, 50), hasMore: rows.length > 50 };
}

export async function deliverStandaloneWebhook(
  actorId: string, context: WebhookContext, webhook: string | null,
  payload: DiscordWebhookPayload, skipReason?: string,
): Promise<{ success: boolean; error?: string; skipped?: boolean }> {
  const database = getPrisma();
  const log = await database.discord_webhook_logs.create({
    data: {
      group_id: context.groupId,
      game_slug: context.gameSlug || null,
      kind: context.kind,
      subject_id: context.subjectId || null,
      actor_id: actorId,
    },
    select: { id: true },
  });
  const result = !skipReason && process.env.STANDALONE_DISCORD_WEBHOOKS_ENABLED !== 'true'
    ? { status: 'failed' as const, httpStatus: null, message: 'Standalone Discord webhook delivery is disabled' }
    : await attemptDiscordWebhook(webhook, payload, skipReason);
  try {
    await database.discord_webhook_logs.update({
      where: { id: log.id },
      data: { status: result.status, http_status: result.httpStatus, error: result.message },
    });
  } catch (error) {
    console.error('[discord] Unable to update standalone webhook log:', error);
    throw new Error('Webhook delivery was attempted but its final status could not be recorded; check Discord before retrying');
  }
  if (result.status === 'failed') console.error('[discord] Delivery failed:', result.message);
  return { success: result.status !== 'failed', skipped: result.status === 'skipped', error: result.message || undefined };
}
