import { getPrisma } from '@/server/data/prisma';
import { EVENT_ROLES } from '@/lib/events';
import { ARCHETYPES } from '@/lib/characters';
import { ROR_CLASSES } from '@/games/returnofreckooning/config';
import { getWowForeverClass } from '@/games/wowforever/config';
import { eventOpen, eventGame, lockEventGroup } from './event-service';
import { memberId, memberObject, MemberRequestError } from './member-request';
import { promoteEventWaitlist } from './event-waitlist';

export async function submitStandaloneGuest(actorId: string | null, input: unknown, allied: boolean) {
  const body = memberObject(input);
  const eventId = memberId(body.eventId);
  const alliedGroup = allied ? memberId(body.alliedClanId) : null;
  const invalid = (message: string): never => { throw new MemberRequestError(400, message); };
  const rawName = body.guestName;
  if (typeof rawName !== 'string' || !rawName.trim() || rawName.length > 255 || /[\u0000-\u001f]/.test(rawName)) return invalid('Invalid guest name');
  const guestName = rawName.trim();
  const email = body.guestEmail === '' || body.guestEmail === undefined || body.guestEmail === null ? null
    : typeof body.guestEmail === 'string' && body.guestEmail.length <= 255 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.guestEmail) ? body.guestEmail.toLowerCase() : invalid('Invalid guest email');
  const role = typeof body.role === 'string' && Object.hasOwn(EVENT_ROLES, body.role) ? body.role : invalid('Invalid event role');
  const classId = body.classId === '' || body.classId === null || body.classId === undefined ? null
    : typeof body.classId === 'string' ? body.classId : invalid('Invalid guest class');
  const database = getPrisma();
  const eventRef = await database.events.findUnique({ where: { id: eventId }, select: { group_id: true } });
  if (!eventRef) throw new MemberRequestError(404, 'Event not found');
  return database.$transaction(async tx => {
    await lockEventGroup(tx, eventRef.group_id, actorId);
    const event = await tx.events.findUnique({ where: { id: eventId } });
    if (!event) throw new MemberRequestError(404, 'Event not found');
    eventOpen(event);
    if (alliedGroup) {
      if (!actorId) throw new MemberRequestError(401, 'Unauthorized');
      const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: alliedGroup, user_id: actorId } } });
      if (!membership || membership.role === 'pending') throw new MemberRequestError(403, 'Not an approved member of the allied group');
      if (!event.allow_allied_signups) throw new MemberRequestError(403, 'Allied signups are disabled');
      const alliances = await tx.alliance_members.findMany({ where: { group_id: event.group_id, status: 'active' }, select: { alliance_id: true } });
      if (alliedGroup === event.group_id || !await tx.alliance_members.count({
        where: { group_id: alliedGroup, status: 'active', alliance_id: { in: alliances.map(row => row.alliance_id) } },
      })) throw new MemberRequestError(403, 'Groups are not allied');
    } else if (!event.is_public) throw new MemberRequestError(403, 'This event is not open to public registration');
    const game = eventGame(event.game_slug);
    const games = await tx.group_games.findMany({ where: { group_id: event.group_id }, select: { game_slug: true, archived: true } });
    if (games.length && !games.some(row => eventGame(row.game_slug) === game && !row.archived)) throw new MemberRequestError(409, 'Game is disabled or archived');
    if (classId && !(game === 'wowforever' ? getWowForeverClass(classId) : game === 'aoc' ? Object.hasOwn(ARCHETYPES, classId)
      : game === 'ror' ? ROR_CLASSES.some(info => info.id === classId) : false)) invalid('Invalid guest class for this game');
    // Nullable SQL unique keys do not deduplicate anonymous signups. The parent lock serializes this check.
    const duplicate = await tx.guest_event_rsvps.findFirst({ where: { event_id: eventId, allied_group_id: alliedGroup,
      OR: [{ guest_name: { equals: guestName, mode: 'insensitive' } }, ...(email ? [{ guest_email: { equals: email, mode: 'insensitive' as const } }] : [])] } });
    if (duplicate) throw new MemberRequestError(409, 'You have already registered for this event');
    const guest = await tx.guest_event_rsvps.create({ data: { event_id: eventId, allied_group_id: alliedGroup,
      guest_name: guestName, guest_email: email, class_id: classId, role, status: 'waitlisted', waitlisted_at: new Date() } });
    await promoteEventWaitlist(tx, event);
    const saved = await tx.guest_event_rsvps.findUniqueOrThrow({ where: { id: guest.id }, select: { id: true, status: true } });
    return { success: true as const, data: saved };
  }, { timeout: 15000 });
}
