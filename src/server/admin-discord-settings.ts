import { Prisma } from '@prisma/client';
import type { AdminCategorySettings, AdminRoleMentions } from '@/lib/adminNotifications';
import { isAdminCategorySettings, isAdminRoleMentions } from '@/lib/adminNotifications';
import { isDiscordWebhookUrl } from '@/lib/discordConfig';
import { getPrisma } from '@/server/data/prisma';
import { groupLock, MemberRequestError, memberId } from '@/server/groups/member-request';

const pageSize = 20;

function assertPreferences(categories: unknown, roles: unknown) {
  if (!isAdminCategorySettings(categories) || !isAdminRoleMentions(roles)) {
    throw new MemberRequestError(400, 'Invalid notification preferences');
  }
  return { categories, roles };
}

function jsonObject(value: object): Prisma.InputJsonObject {
  const result: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' || typeof entry === 'boolean') result[key] = entry;
  }
  return result;
}

function assertWebhookUrl(url: unknown): asserts url is string | null {
  if (url !== null && (typeof url !== 'string' || url.length > 2048 || (url !== '' && !isDiscordWebhookUrl(url)))) {
    throw new MemberRequestError(400, 'Invalid Discord webhook URL');
  }
}

function sameObject(left: unknown, right: object) {
  const stable = (value: object) => JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  return !!left && typeof left === 'object' && !Array.isArray(left)
    && stable(left) === stable(right);
}

async function requireGroupAdmin(tx: Prisma.TransactionClient, groupId: string, userId: string) {
  const group = await tx.groups.findUnique({ where: { id: groupId }, select: { name: true } });
  if (!group) throw new MemberRequestError(404, 'Group not found');
  const membership = await tx.group_members.findUnique({
    where: { group_id_user_id: { group_id: groupId, user_id: userId } }, select: { role: true },
  });
  if (membership?.role !== 'admin') throw new MemberRequestError(403, 'Forbidden');
  return group.name;
}

async function lockSiteSettings(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('site-admin-discord', 0))`);
  await tx.$queryRaw(Prisma.sql`SELECT set_config('request.jwt.claim.sub', ${userId}, true)`);
}

async function readLogs(tx: Prisma.TransactionClient, where: Prisma.admin_discord_notificationsWhereInput, page: number) {
  const rows = await tx.admin_discord_notifications.findMany({
    where,
    select: { id: true, kind: true, status: true, http_status: true, error: true, created_at: true },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    skip: page * pageSize,
    take: pageSize + 1,
  });
  return { logs: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

export async function readStandaloneGroupAdminNotifications(userId: string, rawGroupId: string, page: number) {
  const groupId = memberId(rawGroupId);
  return getPrisma().$transaction(async tx => {
    await requireGroupAdmin(tx, groupId, userId);
    const [config, history] = await Promise.all([
      tx.group_admin_discord.findUnique({ where: { group_id: groupId }, select: { destination_id: true, role_mentions: true, categories: true } }),
      readLogs(tx, { group_id: groupId, destination: 'group' }, page),
    ]);
    return {
      configured: !!config?.destination_id,
      role_mentions: config?.role_mentions || {},
      categories: config?.categories || {},
      ...history,
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function saveStandaloneGroupAdminWebhook(userId: string, rawGroupId: string, rawUrl: unknown) {
  const groupId = memberId(rawGroupId);
  assertWebhookUrl(rawUrl);
  const url = rawUrl?.trim() || null;
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    await requireGroupAdmin(tx, groupId, userId);
    const current = await tx.group_admin_discord.findUnique({
      where: { group_id: groupId },
      select: { admin_discord_destinations: { select: { webhook_url: true } } },
    });
    const previousUrl = current?.admin_discord_destinations?.webhook_url ?? null;
    if (previousUrl === url) return { configured: !!url };
    const destination = url
      ? await tx.admin_discord_destinations.create({ data: { webhook_url: url }, select: { id: true } })
      : null;
    await tx.group_admin_discord.upsert({
      where: { group_id: groupId },
      create: { group_id: groupId, destination_id: destination?.id ?? null, updated_by: userId },
      update: { destination_id: destination?.id ?? null, updated_by: userId, updated_at: new Date() },
    });
    return { configured: !!url };
  });
}

export async function saveStandaloneGroupAdminRoles(userId: string, rawGroupId: string, roles: unknown) {
  const groupId = memberId(rawGroupId);
  if (!isAdminRoleMentions(roles)) throw new MemberRequestError(400, 'Invalid notification role configuration');
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const groupName = await requireGroupAdmin(tx, groupId, userId);
    const current = await tx.group_admin_discord.findUnique({
      where: { group_id: groupId }, select: { role_mentions: true, destination_id: true },
    });
    if (sameObject(current?.role_mentions ?? {}, roles)) return { success: true };
    await tx.group_admin_discord.upsert({
      where: { group_id: groupId },
      create: { group_id: groupId, role_mentions: roles, updated_by: userId },
      update: { role_mentions: roles, updated_by: userId, updated_at: new Date() },
    });
    await tx.admin_discord_notifications.create({
      data: {
        kind: 'webhook_changed', destination: 'group', destination_id: current?.destination_id ?? null,
        group_id: groupId, group_name: groupName, actor_id: userId,
        changes: { notification_role_mentions: 'changed' },
      },
    });
    return { success: true };
  });
}

export async function saveStandaloneGroupAdminPreferences(
  userId: string, rawGroupId: string, categories: unknown, roles: unknown,
) {
  const groupId = memberId(rawGroupId);
  const preferences = assertPreferences(categories, roles);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const groupName = await requireGroupAdmin(tx, groupId, userId);
    const current = await tx.group_admin_discord.findUnique({
      where: { group_id: groupId }, select: { destination_id: true },
    });
    await tx.group_admin_discord.upsert({
      where: { group_id: groupId },
      create: { group_id: groupId, categories: jsonObject(preferences.categories), role_mentions: jsonObject(preferences.roles), updated_by: userId },
      update: { categories: jsonObject(preferences.categories), role_mentions: jsonObject(preferences.roles), updated_by: userId, updated_at: new Date() },
    });
    const disabled = Object.entries(preferences.categories).filter(([, enabled]) => enabled === false).map(([kind]) => kind);
    if (disabled.length) {
      await tx.admin_discord_notifications.updateMany({
        where: { status: 'pending', destination: 'group', group_id: groupId, kind: { in: disabled } },
        data: { status: 'skipped', error: 'Notification category disabled' },
      });
    }
    await tx.admin_discord_notifications.create({
      data: {
        kind: 'webhook_changed', destination: 'group', destination_id: current?.destination_id ?? null,
        group_id: groupId, group_name: groupName, actor_id: userId,
        changes: { notification_preferences: 'changed' },
      },
    });
    return { success: true };
  });
}

export async function readStandaloneSiteAdminNotifications(page: number, fallbackRoles: unknown) {
  return getPrisma().$transaction(async tx => {
    const [config, history] = await Promise.all([
      tx.site_admin_discord.findUnique({
        where: { id: true },
        select: { webhook_override: true, destination_id: true, role_mentions: true, categories: true },
      }),
      readLogs(tx, { destination: 'site' }, page),
    ]);
    const roles = config?.role_mentions ?? fallbackRoles;
    if (!isAdminRoleMentions(roles)) throw new MemberRequestError(500, 'Invalid site notification role configuration');
    return {
      configured: config?.webhook_override ? !!config.destination_id : !!process.env.ADMIN_DISCORD_WEBHOOK_URL,
      role_mentions: roles,
      categories: config?.categories || {},
      ...history,
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function saveStandaloneSiteAdminWebhook(userId: string, rawUrl: unknown) {
  assertWebhookUrl(rawUrl);
  const url = rawUrl?.trim() || null;
  return getPrisma().$transaction(async tx => {
    await lockSiteSettings(tx, userId);
    const destination = url
      ? await tx.admin_discord_destinations.create({ data: { webhook_url: url }, select: { id: true } })
      : null;
    await tx.site_admin_discord.upsert({
      where: { id: true },
      create: { id: true, webhook_override: true, destination_id: destination?.id ?? null, updated_by: userId },
      update: { webhook_override: true, destination_id: destination?.id ?? null, updated_by: userId, updated_at: new Date() },
    });
    await tx.admin_discord_notifications.create({
      data: { kind: 'webhook_changed', destination: 'site', actor_id: userId, changes: { admin_webhook: 'changed' } },
    });
    return { configured: !!url };
  });
}

export async function saveStandaloneSiteAdminPreferences(
  userId: string, categories: unknown, roles: unknown,
) {
  const preferences = assertPreferences(categories, roles);
  return getPrisma().$transaction(async tx => {
    await lockSiteSettings(tx, userId);
    await tx.site_admin_discord.upsert({
      where: { id: true },
      create: { id: true, categories: jsonObject(preferences.categories), role_mentions: jsonObject(preferences.roles), updated_by: userId },
      update: { categories: jsonObject(preferences.categories), role_mentions: jsonObject(preferences.roles), updated_by: userId, updated_at: new Date() },
    });
    const disabled = Object.entries(preferences.categories).filter(([, enabled]) => enabled === false).map(([kind]) => kind);
    if (disabled.length) {
      await tx.admin_discord_notifications.updateMany({
        where: { status: 'pending', destination: 'site', kind: { in: disabled } },
        data: { status: 'skipped', error: 'Notification category disabled' },
      });
    }
    await tx.admin_discord_notifications.create({
      data: { kind: 'webhook_changed', destination: 'site', actor_id: userId, changes: { notification_preferences: 'changed' } },
    });
    return { success: true };
  });
}
