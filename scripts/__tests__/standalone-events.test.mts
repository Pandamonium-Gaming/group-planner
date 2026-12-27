import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from 'pg';
import { setTimeout } from 'node:timers/promises';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneEvent, readStandaloneEvents, readStandalonePublicEvents } from '../../src/server/groups/event-service.ts';
import { submitStandaloneGuest } from '../../src/server/groups/guest-event-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone events and shared member/guest waitlists are authorized, atomic and local', { skip: !connectionString }, async t => {
  if (!connectionString) throw new Error('Standalone test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.equal(url.pathname, '/group_planner_rehearsal_validation');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  process.env.APP_DATABASE_URL = connectionString;
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const db = getPrisma();
  const groupId = randomUUID();
  const otherGroup = randomUUID();
  const allyGroup = randomUUID();
  const users = Object.fromEntries(['admin', 'officer', 'member', 'second', 'third', 'trial', 'pending', 'outsider'].map(role => [role, randomUUID()]));
  const ids = Object.values(users);
  const future = new Date(Date.now() + 86400000).toISOString();
  const mutate = (actor: string, action: string, data: Record<string, unknown> = {}) => mutateStandaloneEvent(users[actor], { action, group_id: groupId, ...data });
  const denied = (operation: Promise<unknown>, status = 403) =>
    assert.rejects(operation, (error: unknown) => error instanceof MemberRequestError && error.status === status);
  const create = async (data: Record<string, unknown> = {}, actor = 'member') => {
    const result = await mutate(actor, 'create_event', { event: { title: 'Local event', event_type: 'raid', starts_at: future, game_slug: 'wowforever', ...data } });
    assert.ok('event' in result && result.event);
    return result.event;
  };
  const rsvp = (actor: string, eventId: string, status = 'attending', role: string | null = null, extra: Record<string, unknown> = {}) =>
    mutate(actor, 'set_rsvp', { event_id: eventId, status, role, ...extra });
  const guest = (eventId: string, name: string, role = 'tank') => submitStandaloneGuest(null, {
    eventId, guestName: name, guestEmail: `${name}@fixture.example`, classId: 'warrior', role,
  }, false);
  try {
    await db.public_users.createMany({ data: ids.map(id => ({ id, discord_id: `fixture-${id}`, display_name: 'Local member' })) });
    await db.groups.createMany({ data: [groupId, otherGroup, allyGroup].map(id => ({
      id, slug: `events-${id}`, name: 'Local events', created_by: users.admin,
    })) });
    await db.group_members.createMany({ data: [
      ...Object.entries(users).filter(([role]) => role !== 'outsider').map(([role, user_id]) => ({
        group_id: groupId, user_id, role: ['second', 'third'].includes(role) ? 'member' : role,
      })),
      { group_id: otherGroup, user_id: users.admin, role: 'admin' },
      { group_id: allyGroup, user_id: users.outsider, role: 'member' },
    ] });
    const own = await db.members.create({ data: { group_id: groupId, user_id: users.member, game_slug: 'wowforever', name: 'Local main', wow_class: 'warrior', wow_main_spec: 'Protection' } });
    const foreign = await db.members.create({ data: { group_id: otherGroup, user_id: users.admin, game_slug: 'wowforever', name: 'Foreign character' } });
    const wrongGame = await db.members.create({ data: { group_id: groupId, user_id: users.member, game_slug: 'aoc', name: 'Other game' } });

    await t.test('approved membership, creator permissions, game scope and strict fields are authoritative', async () => {
      const event = await create();
      for (const actor of ['pending', 'outsider']) {
        await denied(readStandaloneEvents(users[actor], groupId, 'wowforever'));
        await denied(create({}, actor));
        await denied(rsvp(actor, event.id));
      }
      await denied(create({}, 'trial'));
      await denied(mutate('second', 'update_event', { id: event.id, updates: { title: 'Forbidden' } }));
      await denied(mutate('second', 'delete_event', { id: event.id }));
      await mutate('member', 'update_event', { id: event.id, updates: { title: 'Edited locally' } });
      await mutate('officer', 'update_event', { id: event.id, updates: { title: 'Officer edit' } });
      await denied(mutate('admin', 'update_event', { group_id: otherGroup, id: event.id, updates: { title: 'Wrong group' } }), 404);
      for (const data of [
        { created_by: users.admin }, { group_id: otherGroup }, { title: '' }, { title: 'x'.repeat(101) },
        { starts_at: 'yesterday' }, { ends_at: new Date(Date.now()).toISOString() },
        { event_type: 'missions' }, { game_slug: 'bad' }, { max_attendees: -1 }, { tanks_max: 1.5 },
        { is_public: 'true' }, { unknown: true },
      ]) await denied(create(data), 400);
      await denied(mutate('member', 'update_event', { id: event.id, updates: { game_slug: 'aoc' } }), 400);
      await denied(mutate('member', 'update_event', { id: event.id, updates: { id: randomUUID() } }), 400);
      await denied(mutate('member', 'unknown'), 400);
      await denied(readStandaloneEvents(users.member, 'bad', 'wowforever'), 400);
      await rsvp('trial', event.id, 'maybe');
    });

    await t.test('saved permission grants and denials cover reading, RSVP management and event CRUD', async () => {
      const event = await create();
      await db.group_permission_overrides.create({ data: { group_id: groupId, role: 'trial', events_create: true,
        events_read: false, events_rsvp: false, events_manage_rsvps: true } });
      await create({}, 'trial');
      await denied(readStandaloneEvents(users.trial, groupId, 'wowforever'));
      await denied(rsvp('trial', event.id));
      await db.group_permission_overrides.update({ where: { group_id_role: { group_id: groupId, role: 'trial' } }, data: { events_rsvp: true } });
      await denied(readStandaloneEvents(users.trial, groupId, 'wowforever'));
      await rsvp('trial', event.id, 'maybe');
      await db.group_permission_overrides.update({ where: { group_id_role: { group_id: groupId, role: 'trial' } }, data: { events_read: true, events_rsvp: true } });
      await rsvp('trial', event.id, 'attending', null, { target_user_id: users.member });
      await db.group_permission_overrides.create({ data: { group_id: groupId, role: 'officer', events_manage_rsvps: false, events_edit_any: true } });
      await denied(rsvp('officer', event.id, 'attending', null, { target_user_id: users.second }));
      await mutate('officer', 'update_event', { id: event.id, updates: { title: 'Still can edit' } });
      await db.group_permission_overrides.deleteMany({ where: { group_id: groupId } });
    });

    await t.test('RSVPs check target membership and character ownership/game/group, never caller identity', async () => {
      const event = await create();
      for (const character_id of [foreign.id, wrongGame.id]) await denied(rsvp('member', event.id, 'attending', null, { character_id }), 400);
      await denied(rsvp('second', event.id, 'attending', null, { character_id: own.id }), 400);
      await denied(rsvp('member', event.id, 'attending', null, { target_user_id: users.second }));
      await denied(rsvp('officer', event.id, 'attending', null, { target_user_id: users.pending }));
      await denied(rsvp('officer', event.id, 'attending', null, { target_user_id: users.outsider }));
      await denied(rsvp('member', event.id, 'waitlisted'), 400);
      await denied(rsvp('member', event.id, 'attending', 'bad'), 400);
      await rsvp('officer', event.id, 'attending', 'tank', { target_user_id: users.member, character_id: own.id, note: 'Private roster note' });
      const saved = await db.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: event.id, user_id: users.member } } });
      assert.equal(saved.character_id, own.id);
      assert.equal(saved.status, 'attending');
      const view = await readStandaloneEvents(users.member, groupId, 'wowforever');
      const row = view.events.find(row => row.id === event.id);
      assert.equal(row?.event_rsvps[0].character?.wow_main_spec, 'Protection');
      assert.equal(view.current_user_id, users.member);
      await rsvp('member', event.id, 'maybe');
      const preserved = await db.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: event.id, user_id: users.member } } });
      assert.equal(preserved.character_id, own.id);
      assert.equal(preserved.note, 'Private roster note');
      await db.events.update({ where: { id: event.id }, data: { starts_at: new Date('2020-01-01T00:00:00Z') } });
      await rsvp('member', event.id, 'declined');
      const oldEvent = await db.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: event.id, user_id: users.member } } });
      assert.equal(oldEvent.note, 'Private roster note');
      assert.equal(oldEvent.character_id, own.id);
      await rsvp('member', event.id, 'declined', null, { character_id: null, note: null });
      const cleared = await db.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: event.id, user_id: users.member } } });
      assert.equal(cleared.character_id, null);
      assert.equal(cleared.note, null);
    });

    await t.test('concurrent last-slot requests produce one attendee and one stable waitlist entry', async () => {
      const event = await create({ max_attendees: 1 });
      await Promise.all([rsvp('member', event.id), rsvp('second', event.id)]);
      const rows = await db.event_rsvps.findMany({ where: { event_id: event.id } });
      assert.equal(rows.filter(row => row.status === 'attending').length, 1);
      const waiting = rows.find(row => row.status === 'waitlisted')!;
      assert.ok(waiting.waitlisted_at);
      const actor = waiting.user_id === users.member ? 'member' : 'second';
      await rsvp(actor, event.id);
      assert.equal((await db.event_rsvps.findUniqueOrThrow({ where: { id: waiting.id } })).waitlisted_at?.getTime(), waiting.waitlisted_at.getTime());
      const attendee = rows.find(row => row.status === 'attending')!;
      await mutate(attendee.user_id === users.member ? 'member' : 'second', 'remove_rsvp', { event_id: event.id });
      assert.equal((await db.event_rsvps.findUniqueOrThrow({ where: { id: waiting.id } })).status, 'attending');
    });

    await t.test('members and guests share FIFO capacity, preserving older queue positions and promoting on withdrawal', async () => {
      const event = await create({ is_public: true, max_attendees: 1 });
      await rsvp('member', event.id);
      const firstGuest = await guest(event.id, 'first-guest');
      assert.equal(firstGuest.data.status, 'waitlisted');
      await rsvp('second', event.id);
      await mutate('member', 'remove_rsvp', { event_id: event.id });
      assert.equal((await db.guest_event_rsvps.findUniqueOrThrow({ where: { id: firstGuest.data.id } })).status, 'attending');
      assert.equal((await db.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: event.id, user_id: users.second } } })).status, 'waitlisted');
      await denied(mutate('member', 'remove_guest_rsvp', { event_id: event.id, guest_id: firstGuest.data.id }));
      await mutate('officer', 'remove_guest_rsvp', { event_id: event.id, guest_id: firstGuest.data.id });
      assert.equal((await db.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: event.id, user_id: users.second } } })).status, 'attending');
    });

    await t.test('maybe/declined do not consume slots; oldest eligible roles promote without blocking other roles', async () => {
      const event = await create({ max_attendees: 3, tanks_max: 1, clerics_max: 1 });
      await rsvp('member', event.id, 'attending', 'tank');
      assert.equal((await rsvp('second', event.id, 'attending', 'tank')).status, 'waitlisted');
      assert.equal((await rsvp('third', event.id, 'attending', 'cleric')).status, 'attending');
      await rsvp('trial', event.id, 'maybe', 'tank');
      await rsvp('member', event.id, 'declined');
      assert.equal((await db.event_rsvps.findUniqueOrThrow({ where: { event_id_user_id: { event_id: event.id, user_id: users.second } } })).status, 'attending');
      await denied(rsvp('member', event.id, 'attending'), 400);
    });

    await t.test('combined DPS and RoR role caps are enforced; zero capacity queues everyone', async () => {
      const combined = await create({ allow_combined_dps: true, combined_dps_max: 1, ranged_dps_max: 0 });
      assert.equal((await rsvp('member', combined.id, 'attending', 'ranged_dps')).status, 'attending');
      assert.equal((await rsvp('second', combined.id, 'attending', 'melee_dps')).status, 'waitlisted');
      const ror = await create({ game_slug: 'ror', ror_healers_max: 1, ror_dps_max: 0 });
      assert.equal((await rsvp('member', ror.id, 'attending', 'cleric')).status, 'attending');
      assert.equal((await rsvp('second', ror.id, 'attending', 'bard')).status, 'waitlisted');
      assert.equal((await rsvp('third', ror.id, 'attending', 'ranged_dps')).status, 'waitlisted');
      const zero = await create({ max_attendees: 0 });
      assert.equal((await rsvp('member', zero.id)).status, 'waitlisted');
    });

    await t.test('capacity increases promote automatically, reductions never evict existing attendees', async () => {
      const event = await create({ max_attendees: 1 });
      await rsvp('member', event.id);
      await rsvp('second', event.id);
      await mutate('member', 'update_event', { id: event.id, updates: { max_attendees: 2 } });
      assert.equal(await db.event_rsvps.count({ where: { event_id: event.id, status: 'attending' } }), 2);
      await mutate('member', 'update_event', { id: event.id, updates: { max_attendees: 0 } });
      assert.equal(await db.event_rsvps.count({ where: { event_id: event.id, status: 'attending' } }), 2);
      await rsvp('third', event.id);
      assert.equal(await db.event_rsvps.count({ where: { event_id: event.id, status: 'waitlisted' } }), 1);
    });

    await t.test('cancelled/started events reject signups but allow withdrawal without promotion', async () => {
      const event = await create({ max_attendees: 1 });
      await rsvp('member', event.id);
      await rsvp('second', event.id);
      await mutate('member', 'cancel_event', { id: event.id });
      await denied(rsvp('third', event.id), 409);
      await rsvp('member', event.id, 'declined');
      assert.equal(await db.event_rsvps.count({ where: { event_id: event.id, status: 'attending' } }), 0);
      await mutate('member', 'remove_rsvp', { event_id: event.id });
      const past = await create({ starts_at: new Date(Date.now() - 60000).toISOString(), is_public: true });
      await denied(rsvp('member', past.id), 409);
      await denied(guest(past.id, 'past-guest'), 409);
    });

    await t.test('public roster reads expose only public events and never guest emails or RSVP notes', async () => {
      const event = await create({ is_public: true });
      await guest(event.id, 'public-guest');
      await rsvp('member', event.id, 'attending', 'tank', { note: 'Private roster note' });
      const result = await readStandalonePublicEvents(groupId);
      assert.ok(result.events.every(row => row.is_public && row.group_id === groupId));
      assert.ok(result.events.some(row => row.id === event.id));
      assert.ok(!JSON.stringify(result).includes('fixture.example'));
      assert.ok(!JSON.stringify(result).includes('Private roster note'));
      assert.equal(result.events[0].clan?.slug, `events-${groupId}`);
    });

    await t.test('anonymous duplicates are serialized despite nullable SQL keys; allied signups require signed approved membership', async () => {
      const event = await create({ is_public: true, allow_allied_signups: true, max_attendees: 1 });
      const results = await Promise.allSettled([guest(event.id, 'duplicate'), guest(event.id, 'duplicate')]);
      assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
      await denied(guest(event.id, 'duplicate'), 409);
      const alliedInput = { eventId: event.id, guestName: 'Allied guest', classId: 'warrior', role: 'tank', alliedClanId: allyGroup };
      await denied(submitStandaloneGuest(null, alliedInput, true), 401);
      await denied(submitStandaloneGuest(users.member, alliedInput, true));
      await denied(submitStandaloneGuest(users.outsider, alliedInput, true));
      const alliance = await db.alliances.create({ data: { name: 'Local alliance', leader_group_id: groupId } });
      await db.alliance_members.createMany({ data: [groupId, allyGroup].map(group_id => ({ alliance_id: alliance.id, group_id, status: 'active' })) });
      assert.equal((await submitStandaloneGuest(users.outsider, alliedInput, true)).data.status, 'waitlisted');
      await mutate('member', 'update_event', { id: event.id, updates: { allow_allied_signups: false } });
      await denied(submitStandaloneGuest(users.outsider, { ...alliedInput, guestName: 'Second allied' }, true));
    });

    await t.test('announcements use signed creators, permission overrides, explicit scope and CRUD', async () => {
      const result = await mutate('member', 'create_announcement', { announcement: { title: 'Local announcement', content: 'Local content', group_id: groupId, created_by: users.member, is_pinned: true } });
      assert.ok('announcement' in result && result.announcement);
      assert.equal(result.announcement.created_by, users.member);
      await denied(mutate('trial', 'create_announcement', { announcement: { title: 'Denied', content: 'Denied' } }));
      await denied(mutate('member', 'update_announcement', { id: result.announcement.id, updates: { title: 'Denied' } }));
      await mutate('officer', 'update_announcement', { id: result.announcement.id, updates: { title: 'Edited' } });
      await denied(mutate('officer', 'update_announcement', { id: result.announcement.id, updates: { group_id: otherGroup } }), 400);
      await denied(mutate('admin', 'delete_announcement', { group_id: otherGroup, id: result.announcement.id }), 404);
      assert.equal((await readStandaloneEvents(users.member, groupId, 'wowforever')).announcements[0].title, 'Edited');
      await mutate('officer', 'delete_announcement', { id: result.announcement.id });
      await denied(mutate('officer', 'delete_announcement', { id: result.announcement.id }), 404);
    });

    await t.test('database failure rolls back withdrawal and promotion together; event deletion cascades queues', async () => {
      const event = await create({ max_attendees: 1, is_public: true });
      await rsvp('member', event.id);
      const queued = await guest(event.id, 'rollback-guest');
      const constraint = `fixture_event_${event.id.replaceAll('-', '')}`;
      await db.$executeRawUnsafe(`ALTER TABLE public.guest_event_rsvps ADD CONSTRAINT "${constraint}" CHECK (id <> '${queued.data.id}'::uuid OR status <> 'attending') NOT VALID`);
      try {
        await assert.rejects(mutate('member', 'remove_rsvp', { event_id: event.id }));
        assert.equal(await db.event_rsvps.count({ where: { event_id: event.id, status: 'attending' } }), 1);
        assert.equal((await db.guest_event_rsvps.findUniqueOrThrow({ where: { id: queued.data.id } })).status, 'waitlisted');
      } finally { await db.$executeRawUnsafe(`ALTER TABLE public.guest_event_rsvps DROP CONSTRAINT "${constraint}"`); }
      await mutate('member', 'delete_event', { id: event.id });
      assert.equal(await db.guest_event_rsvps.count({ where: { event_id: event.id } }), 0);
      assert.equal(await db.event_rsvps.count({ where: { event_id: event.id } }), 0);
    });

    await t.test('removed/archived games reject event writes and signups, while unrelated announcements remain usable', async () => {
      await db.group_games.createMany({ data: [{ group_id: groupId, game_slug: 'aoc' }, { group_id: groupId, game_slug: 'wowforever', archived: true }] });
      await denied(create(), 409);
      const existing = await db.events.findFirstOrThrow({ where: { group_id: groupId, game_slug: 'wowforever', is_cancelled: false, starts_at: { gt: new Date() } } });
      await denied(rsvp('trial', existing.id), 409);
      const connection = new Client({ connectionString, statement_timeout: 15000 });
      await connection.connect();
      try {
        await connection.query('BEGIN');
        await connection.query('SELECT public.delete_group_game($1::uuid, $2::text, $3::text, $3::text, $4::uuid)',
          [groupId, 'wowforever', 'WoW Forever', users.admin]);
        const racing = denied(create(), 409);
        await setTimeout(60);
        await connection.query('COMMIT');
        await racing;
      } finally {
        await connection.query('ROLLBACK');
        await connection.end();
      }
      await denied(create(), 409);
    });
  } finally {
    await db.groups.deleteMany({ where: { id: { in: [groupId, otherGroup, allyGroup] } } });
    await db.admin_discord_notifications.deleteMany({ where: { OR: [
      { group_id: { in: [groupId, otherGroup, allyGroup] } }, { subject_id: { in: ids } }, { actor_id: { in: ids } },
    ] } });
    await db.public_users.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
});
