import { Prisma, type events } from '@prisma/client';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { GAMES } from '@/lib/games';
import { EVENT_ROLES, isEventTypeAllowedForGame } from '@/lib/events';
import { groupLock, memberId, memberObject, MemberRequestError } from './member-request';
import { promoteEventWaitlist } from './event-waitlist';

const fail = (status: number, message: string): never => { throw new MemberRequestError(status, message); };
export function eventGame(value: unknown): string {
  const slug = value === 'sc' || value === 'star-citizen' ? 'starcitizen' : value;
  if (typeof slug !== 'string' || !Object.hasOwn(GAMES, slug)) return fail(400, 'Invalid game');
  return slug;
}
const gameAliases = (game: string) => game === 'starcitizen' ? ['starcitizen', 'star-citizen', 'sc'] : [game];
async function permissions(tx: Prisma.TransactionClient, userId: string, groupId: string) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!snapshot?.role || snapshot.role === 'pending') return fail(403, 'Forbidden');
  return snapshot.permissions;
}
function requirePermission(grants: string[], permission: string) {
  if (!grants.includes(permission)) fail(403, 'Forbidden');
}
async function activeGame(tx: Prisma.TransactionClient, groupId: string, game: string) {
  const games = await tx.group_games.findMany({ where: { group_id: groupId }, select: { game_slug: true, archived: true } });
  if (games.length && !games.some(row => gameAliases(game).includes(row.game_slug))) {
    throw new MemberRequestError(409, 'This game is no longer enabled for the group', 'game_not_enabled');
  }
  if (games.length && !games.some(row => gameAliases(game).includes(row.game_slug) && !row.archived)) fail(409, 'Game is archived');
}
export async function lockEventGroup(tx: Prisma.TransactionClient, groupId: string, actor: string | null) {
  await groupLock(tx, groupId, actor);
  await tx.$queryRaw`SELECT id FROM public.groups WHERE id = ${groupId}::uuid FOR UPDATE`;
}
export function eventOpen(event: events) {
  if (event.is_cancelled || event.starts_at.getTime() <= Date.now()) fail(409, 'Event signups are closed');
}
function text(value: unknown, limit: number, required = false): string | null {
  if (!required && (value === null || value === '')) return null;
  if (typeof value !== 'string' || value.includes('\0') || value.length > limit || (required && !value.trim())) return fail(400, 'Invalid event text');
  return value.trim();
}
function date(value: unknown): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) return fail(400, 'Invalid event date');
  return new Date(value);
}
const minimums = ['tanks_min', 'clerics_min', 'bards_min', 'ranged_dps_min', 'melee_dps_min', 'ror_tanks_min', 'ror_healers_min', 'ror_dps_min'] as const;
const maximums = ['max_attendees', 'tanks_max', 'clerics_max', 'bards_max', 'ranged_dps_max', 'melee_dps_max', 'combined_dps_max', 'ror_tanks_max', 'ror_healers_max', 'ror_dps_max'] as const;
const flags = ['allow_combined_dps', 'is_public', 'allow_allied_signups', 'is_cancelled'] as const;
type EventChanges = Partial<Pick<events, 'title' | 'description' | 'location' | 'event_type' | 'starts_at' | 'ends_at'
  | typeof minimums[number] | typeof maximums[number] | typeof flags[number]>>;
function eventChanges(input: unknown, groupId: string, userId: string, existing?: events): EventChanges {
  const raw = memberObject(input);
  const allowed = new Set<string>(['group_id', 'created_by', 'game_slug', 'title', 'description', 'location', 'event_type', 'starts_at', 'ends_at', ...minimums, ...maximums, ...flags]);
  if (!Object.keys(raw).length || Object.keys(raw).some(key => !allowed.has(key))) return fail(400, 'Unsupported event fields');
  if (raw.group_id !== undefined && raw.group_id !== groupId) fail(400, 'Cannot change event group');
  if (raw.created_by !== undefined && raw.created_by !== (existing?.created_by ?? userId)) fail(400, 'Cannot change event creator');
  const game = eventGame(raw.game_slug ?? existing?.game_slug ?? 'aoc');
  if (existing && game !== eventGame(existing.game_slug)) fail(400, 'Cannot change event game');
  const data: EventChanges = {};
  for (const field of ['title', 'description', 'location'] as const) {
    if (raw[field] !== undefined || (!existing && field === 'title')) data[field] = text(raw[field], field === 'description' ? 10000 : 100, field === 'title')!;
  }
  if (raw.event_type !== undefined || !existing) {
    const type = raw.event_type;
    if (!isEventTypeAllowedForGame(type, game, existing?.event_type ?? undefined)) return fail(400, 'Invalid event type for this game');
    data.event_type = type;
  }
  if (raw.starts_at !== undefined || !existing) data.starts_at = date(raw.starts_at);
  if (raw.ends_at !== undefined) data.ends_at = raw.ends_at === null ? null : date(raw.ends_at);
  const starts = raw.starts_at === undefined ? existing?.starts_at : date(raw.starts_at);
  const ends = raw.ends_at === undefined ? existing?.ends_at : raw.ends_at === null ? null : date(raw.ends_at);
  if (starts && ends && ends <= starts) fail(400, 'Event end must be after its start');
  for (const field of [...minimums, ...maximums]) {
    const value = raw[field];
    if (value === undefined) continue;
    if (value === null && maximums.some(key => key === field)) { Object.assign(data, { [field]: null }); continue; }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) fail(400, 'Invalid event capacity');
    Object.assign(data, { [field]: value });
  }
  for (const field of flags) {
    const value = raw[field];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') return fail(400, 'Invalid event flag');
    data[field] = value;
  }
  return data;
}

const rosterInclude = {
  event_rsvps: { include: {
    members: { select: { id: true, name: true, primary_archetype: true, secondary_archetype: true, ror_class: true, wow_class: true, wow_main_spec: true } },
    users: { select: { id: true, display_name: true } },
  } },
  guest_event_rsvps: { select: { id: true, event_id: true, allied_group_id: true, guest_name: true, class_id: true, role: true, status: true, created_at: true, updated_at: true, waitlisted_at: true } },
} satisfies Prisma.eventsInclude;
function serializeEvent(row: Prisma.eventsGetPayload<{ include: typeof rosterInclude }>, isPublic = false) {
  return { ...row, event_rsvps: row.event_rsvps.map(({ members, users, note, ...rsvp }) =>
    ({ ...rsvp, ...(isPublic ? {} : { note }), character: members, user: users })) };
}
export async function readStandaloneEvents(userId: string, groupId: string, gameSlug: string) {
  memberId(groupId);
  const game = eventGame(gameSlug);
  return getPrisma().$transaction(async tx => {
    const grants = await permissions(tx, userId, groupId);
    requirePermission(grants, 'events_read');
    const events = await tx.events.findMany({ where: { group_id: groupId, game_slug: { in: gameAliases(game) },
      starts_at: { gte: new Date(Date.now() - 86400000) } }, orderBy: [{ starts_at: 'asc' }, { id: 'asc' }], include: rosterInclude });
    const announcements = await tx.announcements.findMany({ where: { group_id: groupId },
      orderBy: [{ is_pinned: 'desc' }, { created_at: 'desc' }, { id: 'asc' }], take: 20 });
    return { events: events.map(row => serializeEvent(row)), announcements, current_user_id: userId };
  }, { isolationLevel: 'RepeatableRead' });
}
export async function readStandalonePublicEvents(groupId?: string | null) {
  if (groupId) memberId(groupId);
  const rows = await getPrisma().events.findMany({ where: { is_public: true, ...(groupId ? { group_id: groupId } : {}) },
    include: { ...rosterInclude, groups: { select: { id: true, name: true, slug: true } } }, orderBy: [{ starts_at: 'asc' }, { id: 'asc' }] });
  return { events: rows.map(({ groups, ...row }) => ({ ...serializeEvent(row, true), clan: groups })) };
}

export async function mutateStandaloneEvent(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  return getPrisma().$transaction(async tx => {
    await lockEventGroup(tx, groupId, userId);
    const grants = await permissions(tx, userId, groupId);
    if (body.action === 'create_event') {
      requirePermission(grants, 'events_create');
      const raw = memberObject(body.event);
      const game = eventGame(raw.game_slug ?? 'aoc');
      await activeGame(tx, groupId, game);
      const changes = eventChanges(raw, groupId, userId);
      const event = await tx.events.create({ data: {
        ...changes, group_id: groupId, created_by: userId, game_slug: game,
        title: text(raw.title, 100, true)!, starts_at: date(raw.starts_at),
        event_type: isEventTypeAllowedForGame(raw.event_type, game) ? raw.event_type : 'other',
      } });
      return { event };
    }
    if (typeof body.action !== 'string') return fail(400, 'Unsupported event action');
    if (body.action.endsWith('announcement')) {
      const action = body.action;
      if (!['create_announcement', 'update_announcement', 'delete_announcement'].includes(action)) return fail(400, 'Unsupported event action');
      requirePermission(grants, action === 'create_announcement' ? 'announcements_create' : action === 'update_announcement' ? 'announcements_edit' : 'announcements_delete');
      if (action !== 'create_announcement') {
        const found = await tx.announcements.findFirst({ where: { id: memberId(body.id), group_id: groupId } });
        if (!found) return fail(404, 'Announcement not found');
        if (action === 'delete_announcement') {
          await tx.announcements.delete({ where: { id: found.id } });
          return { success: true };
        }
      }
      const raw = memberObject(action === 'create_announcement' ? body.announcement : body.updates);
      if (!Object.keys(raw).length || Object.keys(raw).some(key => !['title', 'content', 'is_pinned', 'group_id', 'created_by'].includes(key))) fail(400, 'Unsupported announcement fields');
      if (raw.group_id !== undefined && raw.group_id !== groupId) fail(400, 'Cannot change announcement group');
      if (raw.created_by !== undefined && (action !== 'create_announcement' || raw.created_by !== userId)) fail(400, 'Cannot change announcement creator');
      const data: Prisma.announcementsUncheckedUpdateInput = { updated_at: new Date() };
      if (raw.title !== undefined || action === 'create_announcement') data.title = text(raw.title, 100, true)!;
      if (raw.content !== undefined || action === 'create_announcement') data.content = text(raw.content, 10000, true)!;
      if (raw.is_pinned !== undefined) {
        if (typeof raw.is_pinned !== 'boolean') fail(400, 'Invalid announcement flag');
        data.is_pinned = raw.is_pinned;
      }
      if (action === 'create_announcement') {
        return { announcement: await tx.announcements.create({ data: { group_id: groupId, created_by: userId,
          title: text(raw.title, 100, true)!, content: text(raw.content, 10000, true)!, is_pinned: raw.is_pinned === true } }) };
      }
      await tx.announcements.update({ where: { id: memberId(body.id) }, data });
      return { success: true };
    }
    if (!['update_event', 'cancel_event', 'delete_event', 'set_rsvp', 'remove_rsvp', 'remove_guest_rsvp'].includes(body.action)) return fail(400, 'Unsupported event action');
    const eventId = memberId(body.event_id ?? body.id);
    const event = await tx.events.findFirst({ where: { id: eventId, group_id: groupId } });
    if (!event) return fail(404, 'Event not found');
    if (body.action === 'set_rsvp' || body.action === 'remove_rsvp') {
      const target = body.target_user_id === null || body.target_user_id === undefined ? userId : memberId(body.target_user_id);
      requirePermission(grants, 'events_rsvp');
      if (target !== userId) requirePermission(grants, 'events_manage_rsvps');
      const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: target } } });
      if (!membership || membership.role === 'pending') fail(403, 'Target is not an approved group member');
      if (body.action === 'remove_rsvp') {
        await tx.event_rsvps.deleteMany({ where: { event_id: eventId, user_id: target } });
        await promoteEventWaitlist(tx, event);
        return { success: true };
      }
      if (!['attending', 'maybe', 'declined'].includes(String(body.status))) fail(400, 'Invalid RSVP status');
      if (body.status !== 'declined') {
        eventOpen(event);
        await activeGame(tx, groupId, eventGame(event.game_slug));
      }
      const role = body.role === null || body.role === undefined ? null : typeof body.role === 'string' && Object.hasOwn(EVENT_ROLES, body.role) ? body.role : fail(400, 'Invalid event role');
      const characterId = body.character_id === null || body.character_id === undefined ? null : memberId(body.character_id);
      if (characterId) {
        const character = await tx.members.findFirst({ where: { id: characterId, group_id: groupId, user_id: target, game_slug: { in: gameAliases(eventGame(event.game_slug)) } } });
        if (!character) fail(400, 'Character must belong to this member, group and game');
      }
      if (body.status === 'attending' && role === null && (event.game_slug === 'ror'
        || minimums.filter(key => !key.startsWith('ror_')).some(key => (event[key] ?? 0) > 0)
        || maximums.filter(key => !key.startsWith('ror_') && key !== 'max_attendees').some(key => event[key] !== null))) fail(400, 'Choose an event role');
      const previous = await tx.event_rsvps.findUnique({ where: { event_id_user_id: { event_id: eventId, user_id: target } } });
      const queuedAt = previous?.status === 'waitlisted' && previous.role === role ? previous.waitlisted_at ?? new Date() : new Date();
      const status = body.status === 'attending' ? previous?.status === 'attending' && previous.role === role ? 'attending' : 'waitlisted' : body.status as 'maybe' | 'declined';
      const data = { status, role, character_id: characterId, note: body.note === undefined ? null : text(body.note, 2000),
        responded_at: new Date(), waitlisted_at: status === 'waitlisted' ? queuedAt : null } satisfies Prisma.event_rsvpsUncheckedUpdateInput;
      await tx.event_rsvps.upsert({ where: { event_id_user_id: { event_id: eventId, user_id: target } },
        create: { ...data, event_id: eventId, user_id: target }, update: data });
      await promoteEventWaitlist(tx, event);
      const saved = await tx.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: eventId, user_id: target } } });
      return { success: true, status: saved.status };
    }
    if (body.action === 'remove_guest_rsvp') {
      requirePermission(grants, 'events_manage_rsvps');
      const removed = await tx.guest_event_rsvps.deleteMany({ where: { id: memberId(body.guest_id), event_id: eventId } });
      if (!removed.count) fail(404, 'Guest RSVP not found');
      await promoteEventWaitlist(tx, event);
      return { success: true };
    }
    const deleting = body.action === 'delete_event';
    if (!grants.includes(deleting ? 'events_delete_any' : 'events_edit_any')
      && !(event.created_by === userId && grants.includes(deleting ? 'events_delete_own' : 'events_edit_own'))) fail(403, 'Forbidden');
    if (deleting) {
      await tx.events.delete({ where: { id: eventId } });
    } else {
      await activeGame(tx, groupId, eventGame(event.game_slug));
      const data = body.action === 'cancel_event' ? { is_cancelled: true } : eventChanges(body.updates, groupId, userId, event);
      const saved = await tx.events.update({ where: { id: eventId }, data: { ...data, updated_at: new Date() } });
      await promoteEventWaitlist(tx, saved);
    }
    return { success: true };
  }, { timeout: 15000 });
}
