import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { PublicClanEventsView } from '../PublicClanEventsView';
import { PublicEventsView } from '../PublicEventsView';
import { EventCard } from '@/components/views/EventCard';

const mockShowError = jest.fn();
let mockTimezone: string | null = 'America/New_York';
let mockUser: { id: string } | null = null;

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));
jest.mock('@/components/auth/AuthProvider', () => ({ useAuthContext: () => ({ user: mockUser }) }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ error: mockShowError }) }));
jest.mock('@/components/views/EventCard', () => ({ EventCard: jest.fn(() => null) }));
jest.mock('@/hooks/useViewerTimezone', () => ({ useViewerTimezone: () => mockTimezone }));

beforeEach(() => {
  jest.clearAllMocks();
  mockTimezone = 'America/New_York';
  mockUser = null;
  jest.mocked(apiFetch).mockResolvedValue({
    ok: true,
    json: async () => ({
      events: [{
        id: 'event-1',
        group_id: 'group-1',
        title: 'Public raid',
        event_rsvps: [{ id: 'rsvp-1', event_id: 'event-1', user_id: 'member-1', status: 'attending', role: 'tank' }],
        guest_event_rsvps: [{ id: 'guest-1', event_id: 'event-1', guest_name: 'Guest', status: 'attending', role: 'cleric' }],
      }],
    }),
  } as Response);
});

it('sends a signed-in member RSVP and refreshes the public roster', async () => {
  mockUser = { id: 'member-1' };
  jest.mocked(apiFetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({ events: [{
      id: 'event-1', group_id: 'group-1', game_slug: 'aoc',
      event_rsvps: [{ id: 'rsvp-1', event_id: 'event-1', user_id: 'member-1', status: 'attending', character_id: 'character-1' }],
      guest_event_rsvps: [],
    }] }),
  } as Response).mockResolvedValueOnce({
    ok: true, json: async () => ({ events: [{
      id: 'event-1', event_rsvps: [{
        user_id: 'member-1', character_id: 'character-1', note: 'Existing private note',
      }],
    }] }),
  } as Response).mockResolvedValueOnce({
    ok: true, json: async () => ({ status: 'waitlisted' }),
  } as Response).mockResolvedValueOnce({
    ok: true, json: async () => ({ events: [] }),
  } as Response);
  render(<PublicClanEventsView groupId="group-1" groupName="Guild" groupSlug="guild" />);
  await waitFor(() => expect(EventCard).toHaveBeenCalled());
  const card = jest.mocked(EventCard).mock.calls[0][0];
  expect(card.userId).toBe('member-1');
  expect(card.event.user_rsvp?.character_id).toBe('character-1');
  await act(async () => {
    await expect(card.onRsvp('attending', 'tank')).resolves.toBe('waitlisted');
  });
  expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/group/events?group_id=group-1&game_slug=aoc',
    expect.objectContaining({ cache: 'no-store' }));
  expect(apiFetch).toHaveBeenNthCalledWith(3, '/api/group/events', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({
      action: 'set_rsvp', group_id: 'group-1', event_id: 'event-1',
      status: 'attending', role: 'tank', character_id: 'character-1', note: 'Existing private note',
    }),
  }));
  expect(apiFetch).toHaveBeenCalledTimes(4);
});

it('surfaces RSVP authorization failures without reporting success or refreshing', async () => {
  mockUser = { id: 'nonmember' };
  jest.mocked(apiFetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({ events: [{ id: 'event-1', group_id: 'group-1', event_rsvps: [], guest_event_rsvps: [] }] }),
  } as Response).mockResolvedValueOnce({
    ok: false, status: 403, json: async () => ({ error: 'Forbidden' }),
  } as Response);
  render(<PublicClanEventsView groupId="group-1" groupName="Guild" groupSlug="guild" />);
  await waitFor(() => expect(EventCard).toHaveBeenCalled());
  await expect(jest.mocked(EventCard).mock.calls[0][0].onRsvp('attending', null)).rejects.toThrow('Forbidden');
  expect(apiFetch).toHaveBeenCalledTimes(2);
});

it('does not overwrite an existing RSVP when the private note is missing', async () => {
  mockUser = { id: 'member-1' };
  jest.mocked(apiFetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({ events: [{ id: 'event-1', group_id: 'group-1', event_rsvps: [], guest_event_rsvps: [] }] }),
  } as Response).mockResolvedValueOnce({
    ok: true,
    json: async () => ({ events: [{ id: 'event-1', event_rsvps: [{ user_id: 'member-1', character_id: null }] }] }),
  } as Response);
  render(<PublicClanEventsView groupId="group-1" groupName="Guild" groupSlug="guild" />);
  await waitFor(() => expect(EventCard).toHaveBeenCalled());
  await expect(jest.mocked(EventCard).mock.calls[0][0].onRsvp('attending', null)).rejects.toThrow('Invalid RSVP response');
  expect(apiFetch).toHaveBeenCalledTimes(2);
});

it('uses the event group when responding from the cross-group public list', async () => {
  mockUser = { id: 'member-1' };
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockResolvedValue({
    ok: true, json: async () => ({ events: [{
      id: 'event-2', group_id: 'group-2', game_slug: 'aoc',
      clan: { id: 'group-2', name: 'Other guild', slug: 'other-guild' },
      event_rsvps: [], guest_event_rsvps: [],
    }] }),
  } as Response);
  jest.mocked(apiFetch).mockResolvedValueOnce({
    ok: true, json: async () => ({ events: [{ id: 'event-2', event_rsvps: [] }] }),
  } as Response).mockResolvedValueOnce({
    ok: true, json: async () => ({ status: 'attending' }),
  } as Response);
  try {
    render(<PublicEventsView />);
    await waitFor(() => expect(EventCard).toHaveBeenCalled());
    await act(async () => {
      await expect(jest.mocked(EventCard).mock.calls[0][0].onRsvp('attending', null)).resolves.toBe('attending');
    });
    expect(apiFetch).toHaveBeenCalledWith('/api/group/events', expect.objectContaining({
      body: JSON.stringify({
        action: 'set_rsvp', group_id: 'group-2', event_id: 'event-2',
        status: 'attending', role: null, character_id: null, note: null,
      }),
    }));
  } finally {
    global.fetch = originalFetch;
  }
});

it('does not display event times when a signed-in timezone is unavailable', async () => {
  mockTimezone = null;
  render(<PublicClanEventsView groupId="group-1" groupName="Guild" groupSlug="guild" />);
  expect(screen.getByRole('alert')).toHaveTextContent('event.timezoneUnavailable');
  await waitFor(() => expect(apiFetch).toHaveBeenCalled());
  expect(EventCard).not.toHaveBeenCalled();
});

it('loads public events and derives RSVP counts through the shared API', async () => {
  render(<PublicClanEventsView groupId="group-1" groupName="Guild" groupSlug="guild" />);

  await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(
    '/api/events/public?group_id=group-1',
    { cache: 'no-store' },
  ));
  await waitFor(() => expect(EventCard).toHaveBeenCalled());
  expect(jest.mocked(EventCard).mock.calls[0][0].event).toMatchObject({
    title: 'Public raid',
    rsvp_counts: { attending: 2 },
    role_counts: { tank: { attending: 1 }, cleric: { attending: 1 } },
  });
  expect(jest.mocked(EventCard).mock.calls[0][0].timezone).toBe('America/New_York');
  expect(mockShowError).not.toHaveBeenCalled();
});

it('shows public event API failures through the existing toast', async () => {
  jest.mocked(apiFetch).mockResolvedValue({
    ok: false,
    status: 500,
    json: async () => ({ error: 'Could not load events' }),
  } as Response);
  render(<PublicClanEventsView groupId="group-1" groupName="Guild" groupSlug="guild" />);

  await waitFor(() => expect(mockShowError).toHaveBeenCalledWith('Failed to load events'));
  expect(screen.getByText('No Public Events')).toBeInTheDocument();
});
