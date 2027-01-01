import type { events, Prisma } from '@prisma/client';

type Slot = { role: string | null };
export function hasEventSlot(event: events, attending: Slot[], role: string | null): boolean {
  if (event.max_attendees !== null && attending.length >= event.max_attendees) return false;
  const count = (roles: string[]) => attending.filter(row => row.role !== null && roles.includes(row.role)).length;
  if (event.game_slug === 'ror') {
    const category = role === 'tank' ? 'tanks' : role === 'cleric' || role === 'bard' ? 'healers' : 'dps';
    const roles = category === 'tanks' ? ['tank'] : category === 'healers' ? ['cleric', 'bard'] : ['ranged_dps', 'melee_dps'];
    const limit = event[`ror_${category}_max`];
    return role !== null && (limit === null || count(roles) < limit);
  }
  if (event.allow_combined_dps && (role === 'ranged_dps' || role === 'melee_dps')) {
    return event.combined_dps_max === null || count(['ranged_dps', 'melee_dps']) < event.combined_dps_max;
  }
  const limits: Record<string, number | null> = {
    tank: event.tanks_max, cleric: event.clerics_max, bard: event.bards_max,
    ranged_dps: event.ranged_dps_max, melee_dps: event.melee_dps_max,
  };
  return role === null || limits[role] === null || count([role]) < limits[role];
}

export async function promoteEventWaitlist(tx: Prisma.TransactionClient, event: events) {
  if (event.is_cancelled || event.starts_at.getTime() <= Date.now()) return;
  const members = await tx.event_rsvps.findMany({ where: { event_id: event.id }, include: {
    users: { select: { group_members_group_members_user_idTousers: { where: { group_id: event.group_id }, select: { role: true } } } },
    members: { select: { group_id: true, game_slug: true, user_id: true } },
  } });
  const guests = await tx.guest_event_rsvps.findMany({ where: { event_id: event.id } });
  const attending: Slot[] = [...members, ...guests].filter(row => row.status === 'attending');
  const queue = [
    ...members.filter(row => row.status === 'waitlisted').map(row => ({ ...row, guest: false })),
    ...guests.filter(row => row.status === 'waitlisted').map(row => ({ ...row, guest: true })),
  ].sort((a, b) => (a.waitlisted_at?.getTime() ?? 0) - (b.waitlisted_at?.getTime() ?? 0) || a.id.localeCompare(b.id));
  for (const row of queue) {
    if ('users' in row && (!row.users.group_members_group_members_user_idTousers.some(member => member.role !== 'pending')
      || (row.members && (row.members.group_id !== event.group_id || row.members.user_id !== row.user_id
        || (row.members.game_slug !== event.game_slug
          && !(['sc', 'starcitizen', 'star-citizen'].includes(row.members.game_slug)
            && ['sc', 'starcitizen', 'star-citizen'].includes(event.game_slug))))))) continue;
    if (!hasEventSlot(event, attending, row.role)) continue;
    if (row.guest) {
      await tx.guest_event_rsvps.update({ where: { id: row.id }, data: { status: 'attending', waitlisted_at: null, updated_at: new Date() } });
    } else {
      await tx.event_rsvps.update({ where: { id: row.id }, data: { status: 'attending', waitlisted_at: null } });
    }
    attending.push(row);
  }
}
