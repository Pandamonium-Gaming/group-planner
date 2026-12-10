import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { PublicClanEventsView } from '../PublicClanEventsView';
import { EventCard } from '@/components/views/EventCard';

const mockShowError = jest.fn();
let mockTimezone: string | null = 'America/New_York';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ error: mockShowError }) }));
jest.mock('@/components/views/EventCard', () => ({ EventCard: jest.fn(() => null) }));
jest.mock('@/hooks/useViewerTimezone', () => ({ useViewerTimezone: () => mockTimezone }));

beforeEach(() => {
  jest.clearAllMocks();
  mockTimezone = 'America/New_York';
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
