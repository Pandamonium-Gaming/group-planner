import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { EventsList } from '../EventsList';
import { EventCard } from '../EventCard';
import { EventForm } from '@/components/forms/EventForm';
import { withEventRoster, type Event } from '@/lib/events';

jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: jest.fn() }) }));
jest.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ loading: false, hasPermission: () => true }) }));
jest.mock('@/contexts/ArchiveStatusContext', () => ({ useArchiveStatus: () => ({ isGameArchived: false }) }));
jest.mock('../EventCard', () => ({ EventCard: jest.fn(({ onEdit }) => <button onClick={onEdit}>Edit fixture</button>) }));
jest.mock('@/components/forms/EventForm', () => ({ EventForm: jest.fn(() => null) }));

it('passes the saved timezone to cards and both creation and edit forms', () => {
  const event = withEventRoster({
    id: 'event', group_id: 'group', created_by: 'user', starts_at: '2099-01-01T20:00:00Z',
    is_cancelled: false, game_slug: 'aoc',
  } as Event);
  render(<EventsList events={[event]} announcements={[]} timezone="Asia/Tokyo" groupId="group" userId="user"
    characters={[]} onCreateEvent={jest.fn()} onUpdateEvent={jest.fn()} onCancelEvent={jest.fn()}
    onDeleteEvent={jest.fn()} onRsvp={jest.fn()} onCreateAnnouncement={jest.fn()}
    onUpdateAnnouncement={jest.fn()} onDeleteAnnouncement={jest.fn()} />);
  expect(jest.mocked(EventCard).mock.calls[0][0].timezone).toBe('Asia/Tokyo');
  fireEvent.click(screen.getByTitle('Create event'));
  expect(jest.mocked(EventForm).mock.calls.at(-1)?.[0].timezone).toBe('Asia/Tokyo');
  fireEvent.click(screen.getByText('Edit fixture'));
  expect(jest.mocked(EventForm).mock.calls.at(-1)?.[0]).toMatchObject({
    timezone: 'Asia/Tokyo', isEditing: true,
  });
});

it('blocks event scheduling without a timezone while keeping announcements available', () => {
  jest.mocked(EventCard).mockClear();
  render(<EventsList events={[]} announcements={[{
    id: 'notice', group_id: 'group', created_by: 'user', title: 'Guild notice',
    content: 'Fixture announcement', is_pinned: true, created_at: '', updated_at: '',
  }]} timezone={null} groupId="group" userId="user" characters={[]}
    onCreateEvent={jest.fn()} onUpdateEvent={jest.fn()} onCancelEvent={jest.fn()}
    onDeleteEvent={jest.fn()} onRsvp={jest.fn()} onCreateAnnouncement={jest.fn()}
    onUpdateAnnouncement={jest.fn()} onDeleteAnnouncement={jest.fn()} />);
  expect(screen.getByRole('alert')).toHaveTextContent('event.timezoneUnavailable');
  expect(screen.getByTitle('Create event')).toBeDisabled();
  expect(screen.getByTitle('Create announcement')).toBeEnabled();
  expect(screen.getByText('Guild notice')).toBeInTheDocument();
  expect(EventCard).not.toHaveBeenCalled();
});
