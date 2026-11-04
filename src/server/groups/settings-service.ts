import type { Prisma } from '@prisma/client';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { isDiscordWebhookUrl } from '@/lib/discordConfig';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';
import { recruitmentApplicationSelect } from './settings-contract';

const prefixes = ['aoc', 'sc', 'ror', 'wowforever'] as const;
const recruitment = ['recruitment_open', 'recruitment_message', 'public_description'] as const;
const gameFields = ['webhook_url', 'events_webhook_url', 'announcement_role_id', 'events_role_id',
  'recruitment_open', 'recruitment_message', 'public_description', 'ranks_enabled', 'custom_ranks'] as const;
const baseFields = ['is_public', ...recruitment, 'approval_required', 'default_role',
  'group_webhook_url', 'group_welcome_webhook_url', 'notify_on_events', 'notify_on_announcements'] as const;
const fieldNames = [...baseFields, ...prefixes.flatMap(prefix => gameFields.map(field => `${prefix}_${field}` as const))] satisfies (keyof Prisma.groupsSelect)[];
const allowed = new Set<string>(fieldNames);

function permission(field: string) {
  if (field.endsWith('_ranks_enabled') || field.endsWith('_custom_ranks')) return 'settings_edit_roles';
  if (field === 'is_public' || field === 'approval_required' || field === 'default_role'
    || recruitment.some(key => field === key || field.endsWith(`_${key}`))) return 'recruitment_manage';
  return 'settings_edit';
}

async function access(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!snapshot?.role || snapshot.role === 'pending') throw new MemberRequestError(403, 'Forbidden');
  return snapshot.permissions;
}

function authorize(fields: string[], permissions: string[]) {
  if (!fields.length || fields.some(field => !allowed.has(field))) throw new MemberRequestError(400, 'Unsupported settings fields');
  if (fields.some(field => !permissions.includes(permission(field)))) throw new MemberRequestError(403, 'Forbidden');
}

function validate(field: string, value: unknown): unknown {
  if (field === 'default_role') {
    if (value !== 'trial' && value !== 'member') throw new MemberRequestError(400, 'Invalid default membership role');
    return value;
  }
  if (field.endsWith('_custom_ranks')) {
    if (!Array.isArray(value) || value.length > 100) throw new MemberRequestError(400, 'Invalid game ranks');
    const ids = new Set<string>();
    const levels = new Set<number>();
    return value.map(entry => {
      const rank = memberObject(entry);
      if (Object.keys(rank).some(key => !['id', 'name', 'hierarchy'].includes(key))
        || typeof rank.id !== 'string' || !rank.id.trim() || rank.id.length > 100
        || typeof rank.name !== 'string' || !rank.name.trim() || rank.name.length > 100
        || /[\u0000-\u001f]/.test(rank.id + rank.name)
        || typeof rank.hierarchy !== 'number' || !Number.isInteger(rank.hierarchy) || rank.hierarchy < 1 || rank.hierarchy > 100
        || ids.has(rank.id.trim()) || levels.has(rank.hierarchy)) throw new MemberRequestError(400, 'Invalid or duplicate game rank');
      ids.add(rank.id.trim());
      levels.add(rank.hierarchy);
      return { id: rank.id.trim(), name: rank.name.trim(), hierarchy: rank.hierarchy };
    });
  }
  if (field.endsWith('_webhook_url') || field.endsWith('_role_id')
    || field.endsWith('recruitment_message') || field.endsWith('public_description')) {
    if (value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > (field.endsWith('_webhook_url') ? 2048 : field.endsWith('_role_id') ? 20 : 10000)
      || value.includes('\0')) throw new MemberRequestError(400, 'Invalid settings text');
    const trimmed = value.trim();
    if (field.endsWith('_webhook_url') && !isDiscordWebhookUrl(trimmed)) throw new MemberRequestError(400, 'Invalid Discord webhook URL');
    if (field.endsWith('_role_id') && !/^\d{17,20}$/.test(trimmed)) throw new MemberRequestError(400, 'Invalid Discord role ID');
    return trimmed || null;
  }
  if (typeof value !== 'boolean') throw new MemberRequestError(400, 'Invalid settings flag');
  return value;
}

export async function readStandaloneSettings(userId: string, groupId: string, view: string | null, fields: string | null) {
  memberId(groupId);
  return getPrisma().$transaction(async tx => {
    const permissions = await access(tx, userId, groupId);
    if (view === 'recruitment_overview') {
      const settings = await tx.groups.findUnique({ where: { id: groupId }, select: {
        is_public: true, recruitment_open: true, recruitment_message: true,
        public_description: true, approval_required: true, default_role: true,
      } });
      if (!settings) throw new MemberRequestError(404, 'Group not found');
      const canManage = permissions.includes('recruitment_manage');
      const applications = canManage ? await tx.recruitment_applications.findMany({
        where: { group_id: groupId }, orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        select: recruitmentApplicationSelect,
      }) : [];
      return { settings, applications, can_manage_recruitment: canManage };
    }
    if (view !== 'group_fields') throw new MemberRequestError(400, 'Unsupported settings view');
    const requested = [...new Set((fields ?? '').split(',').map(field => field.trim()).filter(Boolean))];
    authorize(requested, permissions);
    const select: Prisma.groupsSelect = {};
    for (const field of requested) Object.assign(select, { [field]: true });
    const selected = await tx.groups.findUnique({ where: { id: groupId }, select });
    if (!selected) throw new MemberRequestError(404, 'Group not found');
    const result: Record<string, unknown> = selected;
    return { fields: result };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneSettings(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    // Take the deletion function's parent lock before checking game configuration.
    await tx.$queryRaw`SELECT id FROM public.groups WHERE id = ${groupId}::uuid FOR UPDATE`;
    const permissions = await access(tx, userId, groupId);
    if (body.action === 'update_group_fields') {
      const changes = memberObject(body.changes);
      authorize(Object.keys(changes), permissions);
      const configured = await tx.group_games.findMany({ where: { group_id: groupId }, select: { game_slug: true } });
      for (const prefix of prefixes) {
        const slug = prefix === 'sc' ? 'starcitizen' : prefix;
        if (configured.length && Object.keys(changes).some(field => field.startsWith(`${prefix}_`))
          && !configured.some(game => game.game_slug === slug || (prefix === 'sc' && game.game_slug === 'star-citizen'))) {
          throw new MemberRequestError(409, 'This game is no longer enabled for the group', 'game_not_enabled');
        }
      }
      const data: Prisma.groupsUpdateManyMutationInput = {};
      for (const [field, value] of Object.entries(changes)) Object.assign(data, { [field]: validate(field, value) });
      const result = await tx.groups.updateMany({ where: { id: groupId }, data });
      if (!result.count) throw new MemberRequestError(404, 'Group not found');
      return { success: true };
    }
    if (body.action === 'update_recruitment_application') {
      if (!permissions.includes('recruitment_manage')) throw new MemberRequestError(403, 'Forbidden');
      const id = memberId(body.application_id);
      if (body.status !== 'accepted' && body.status !== 'rejected') throw new MemberRequestError(400, 'Invalid application status');
      const result = await tx.recruitment_applications.updateMany({ where: { id, group_id: groupId },
        data: { status: body.status, reviewed_at: new Date(), reviewed_by: userId } });
      if (!result.count) throw new MemberRequestError(404, 'Application not found');
      return { success: true };
    }
    throw new MemberRequestError(400, 'Unsupported settings action');
  });
}
