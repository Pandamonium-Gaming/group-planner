import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EventCard } from '../EventCard';
import { withEventRoster, type Event, type EventRsvp, type GuestEventRsvp } from '@/lib/events';
import type { CharacterWithProfessions } from '@/lib/types';
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: mockToast }) }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({
  loading: false, hasPermission: (key: string) => mockPermissions.includes(key),
}) }));
jest.mock('@/components/forms/AnonymousGuestForm', () => ({ AnonymousGuestForm: () => <div>Guest signup</div> }));
jest.mock('@/components/ui/ConfirmDialog', () => ({ ConfirmDialog: () => null }));
const mockToast = jest.fn();
let mockPermissions: string[] = [];
const event: Event = {
  id: 'event-one', group_id: 'group-one', game_slug: 'wowforever', created_by: 'owner',
  title: 'Local raid', description: null, event_type: 'raid', starts_at: '2099-01-01T20:00:00Z',
  ends_at: null, location: null, max_attendees: 1, tanks_min: 0, clerics_min: 0, bards_min: 0,
  ranged_dps_min: 0, melee_dps_min: 0, tanks_max: null, clerics_max: null, bards_max: null,
  ranged_dps_max: null, melee_dps_max: null, allow_combined_dps: false, combined_dps_max: null,
  ror_tanks_min: 0, ror_tanks_max: null, ror_healers_min: 0, ror_healers_max: null, ror_dps_min: 0,
  ror_dps_max: null, is_public: false, allow_allied_signups: true, is_cancelled: false,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};
const member = (id: string, status: EventRsvp['status']): EventRsvp => ({
  id, event_id: event.id, user_id: id, character_id: null, role: null, note: null, status,
  responded_at: '2026-11-03T19:00:00Z', waitlisted_at: '2026-11-03T19:00:00Z', user: { id, display_name: id },
});
const guest: GuestEventRsvp = { id: 'guest', event_id: event.id, guest_name: 'Local guest', role: 'tank',
  allied_group_id: null, class_id: null, status: 'waitlisted', waitlisted_at: '2026-11-03T19:01:00Z',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const props = { timezone: 'UTC', groupId: 'group-one', userId: 'self', characters: [], onRsvp: jest.fn() };
beforeEach(() => {
  jest.clearAllMocks();
  mockPermissions = [];
  props.onRsvp.mockResolvedValue('waitlisted');
});
const expand = () => fireEvent.click(screen.getByText('Local raid'));

it('counts member and guest statuses independently and renders the shared FIFO waitlist', () => {
  const data = withEventRoster({ ...event, event_rsvps: [member('attendee', 'attending'), { ...member('queued', 'waitlisted'), role: 'bard' }],
    guest_event_rsvps: [guest, { ...guest, id: 'maybe', status: 'maybe' }] });
  expect(data.rsvp_counts).toEqual({ attending: 1, maybe: 1, declined: 0, waitlisted: 2 });
  expect(data.role_counts.tank.attending).toBe(0);
  render(<EventCard {...props} event={data} />);
  expand();
  const list = screen.getByRole('region', { name: 'eventWaitlist.title' });
  expect(list).toHaveTextContent('1. queued');
  expect(list).toHaveTextContent('wowForever.eventRoles.healer');
  expect(list).toHaveTextContent('2. Local guest');
});

it('allows a full event signup to join the server waitlist and reports its actual saved status', async () => {
  const data = withEventRoster({ ...event, event_rsvps: [member('attendee', 'attending')] });
  render(<EventCard {...props} event={data} />);
  expand();
  const join = screen.getByRole('button', { name: 'eventWaitlist.join' });
  expect(join).toBeEnabled();
  fireEvent.click(join);
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith('success', 'eventWaitlist.joined'));
  expect(props.onRsvp).toHaveBeenCalledWith('attending', null, undefined, undefined);
});

it('keeps guest signup available but hides member controls from anonymous public visitors', () => {
  render(<EventCard {...props} userId="" isPublicView event={withEventRoster({ ...event, is_public: true })} />);
  expand();
  expect(screen.getByText('Guest signup')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Attending' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Maybe' })).not.toBeInTheDocument();
});

it('offers guests and signed-in users separate signups without public admin controls', async () => {
  mockPermissions = ['events_manage_rsvps'];
  render(<EventCard {...props} isPublicView event={withEventRoster({ ...event, is_public: true })} />);
  expand();
  expect(screen.getByText('Guest signup')).toBeInTheDocument();
  expect(screen.queryByText('Respond on behalf of member')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Attending' }));
  await waitFor(() => expect(props.onRsvp).toHaveBeenCalledWith('attending', null, undefined, undefined));
});

it('reports a rejected public RSVP as an error rather than success', async () => {
  props.onRsvp.mockRejectedValue(new Error('Forbidden'));
  render(<EventCard {...props} isPublicView event={withEventRoster({ ...event, is_public: true })} />);
  expand();
  fireEvent.click(screen.getByRole('button', { name: 'Attending' }));
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith('error', 'Forbidden'));
  expect(mockToast).not.toHaveBeenCalledWith('success', expect.anything());
});

it('allows a WoW healer signup when the event and healer role are full', async () => {
  const healer = { ...member('attendee', 'attending'), role: 'bard' as const };
  const data = withEventRoster({ ...event, clerics_max: 1, event_rsvps: [healer] });
  expect(data.role_counts.cleric.attending).toBe(1);
  render(<EventCard {...props} event={data} />);
  expand();
  const join = screen.getByRole('button', { name: /wowForever.eventRoles.healer/ });
  expect(join).toBeEnabled();
  fireEvent.click(join);
  await waitFor(() => expect(props.onRsvp).toHaveBeenCalledWith('attending', 'cleric', undefined, undefined));
  expect(mockToast).toHaveBeenCalledWith('success', 'eventWaitlist.joined');
});

it.each(['events_edit_any', 'events_delete_any'])('does not grant RSVP management through %s', permission => {
  mockPermissions = [permission];
  render(<EventCard {...props} canManage event={withEventRoster({ ...event })} />);
  expand();
  expect(screen.queryByText('Respond on behalf of member')).not.toBeInTheDocument();
});

it('exposes RSVP management only through its dedicated permission and uses the target member character', async () => {
  mockPermissions = ['events_manage_rsvps'];
  const characters = [
    { id: 'self-char', user_id: 'self', name: 'My character', is_main: true },
    { id: 'other-char', user_id: 'other', name: 'Other character', is_main: true },
  ] as CharacterWithProfessions[];
  render(<EventCard {...props} characters={characters} event={withEventRoster({ ...event })} />);
  expand();
  fireEvent.click(screen.getByLabelText('Respond on behalf of member'));
  fireEvent.click(screen.getByRole('button', { name: 'Other character' }));
  fireEvent.click(screen.getByRole('button', { name: 'Attending' }));
  await waitFor(() => expect(props.onRsvp).toHaveBeenCalledWith('attending', null, 'other-char', 'other'));
});

it('keeps withdrawal available after cancellation and exposes role choices for zero/max-only limits', async () => {
  const data = withEventRoster({ ...event, is_cancelled: true, event_rsvps: [member('self', 'waitlisted')] }, 'self');
  const { rerender } = render(<EventCard {...props} event={data} />);
  expand();
  fireEvent.click(screen.getByRole('button', { name: 'eventWaitlist.withdraw' }));
  await waitFor(() => expect(props.onRsvp).toHaveBeenCalledWith('declined', null, undefined, undefined));
  rerender(<EventCard {...props} event={withEventRoster({ ...event, tanks_max: 0 })} />);
  expect(screen.getByRole('button', { name: /Tank/ })).toBeEnabled();
});
