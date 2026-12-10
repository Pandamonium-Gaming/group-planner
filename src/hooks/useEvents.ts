'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Event, EventWithRsvps, EventRsvp, GuestEventRsvp, RsvpStatus, EventRole, Announcement, isEventTypeAllowedForGame, withEventRoster } from '@/lib/events';
import { postEventNotification, postAnnouncementNotification } from '@/lib/webhookClient';
import { useToast } from '@/contexts/ToastContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiFetch } from '@/lib/apiFetch';

interface UseEventsReturn {
  events: EventWithRsvps[];
  announcements: Announcement[];
  loading: boolean;
  error: string | null;
  // Event actions
  createEvent: (event: Omit<Event, 'id' | 'created_at' | 'updated_at' | 'is_cancelled'>, sendDiscordNotification: boolean) => Promise<Event | null>;
  updateEvent: (id: string, updates: Partial<Event>) => Promise<void>;
  cancelEvent: (id: string) => Promise<void>;
  deleteEvent: (id: string) => Promise<void>;
  // RSVP actions  
  setRsvp: (eventId: string, status: RsvpStatus, role?: EventRole | null, characterId?: string, targetUserId?: string, note?: string) => Promise<RsvpStatus | void>;
  removeRsvp: (eventId: string) => Promise<void>;
  removeGuestRsvp: (eventId: string, guestId: string) => Promise<void>;
  // Announcement actions
  createAnnouncement: (announcement: Omit<Announcement, 'id' | 'created_at' | 'updated_at'>, sendDiscordNotification: boolean) => Promise<void>;
  updateAnnouncement: (id: string, updates: Partial<Announcement>) => Promise<void>;
  deleteAnnouncement: (id: string) => Promise<void>;
  // Utils
  refresh: () => Promise<void>;
}

export function useEvents(groupId: string | null, userId: string | null, gameSlug?: string, _clanSlug?: string): UseEventsReturn {
  const { showToast } = useToast();
  const { t } = useLanguage();
  const [events, setEvents] = useState<EventWithRsvps[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestGeneration = useRef(0);

  // Reset state when groupId or gameSlug changes (prevent stale data on route transition)
  useEffect(() => {
    const timerId = setTimeout(() => {
      setEvents([]);
      setAnnouncements([]);
      setLoading(true);
    }, 0);

    return () => clearTimeout(timerId);
  }, [groupId, gameSlug, userId]);

  const fetchEventsViaApi = useCallback(async () => {
    if (!groupId) {
      throw new Error('Group is required to load events');
    }

    const response = await apiFetch(
      `/api/group/events?group_id=${encodeURIComponent(groupId)}&game_slug=${encodeURIComponent(gameSlug || 'aoc')}`,
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      }
    );

    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string; details?: string };
      throw new Error(payload.details || payload.error || `Failed to load events (${response.status})`);
    }

    const payload = (await response.json()) as {
      events?: Array<Event & { event_rsvps?: EventRsvp[]; guest_event_rsvps?: GuestEventRsvp[] }>;
      announcements?: Announcement[];
      current_user_id?: string;
    };

    if (!Array.isArray(payload.events) || !Array.isArray(payload.announcements)
      || payload.events.some(event => !Array.isArray(event.event_rsvps) || !Array.isArray(event.guest_event_rsvps))) {
      throw new Error('Invalid event response');
    }
    const eventsWithRsvps = payload.events.map(event => withEventRoster(event, payload.current_user_id ?? userId));

    return {
      events: eventsWithRsvps,
      announcements: payload.announcements || [],
    };
  }, [gameSlug, groupId, userId]);

  const callEventsApi = async <T,>(body: Record<string, unknown>, actionName: string): Promise<T> => {
    const response = await apiFetch('/api/group/events', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json() as T & { error?: string; details?: string };
    if (!response.ok) {
      const message = payload.details || payload.error || `Failed to ${actionName} (${response.status})`;
      setError(message);
      throw new Error(message);
    }
    return payload;
  };

  const fetchData = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setLoading(true);
    setError(null);

    if (!groupId) {
      setEvents([]);
      setAnnouncements([]);
      setLoading(false);
      return;
    }

    try {
      const payload = await fetchEventsViaApi();
      if (generation !== requestGeneration.current) return;
      setEvents(payload.events);
      setAnnouncements(payload.announcements);
    } catch (err) {
      if (generation !== requestGeneration.current) return;
      console.error('Error fetching events via API:', err);
      setEvents([]);
      setAnnouncements([]);
      setError(err instanceof Error ? err.message : 'Failed to load events');
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }, [fetchEventsViaApi, groupId]);

  // Initial fetch
  useEffect(() => {
    if (groupId) {
      const timerId = setTimeout(() => {
        void fetchData();
      }, 0);

      return () => { clearTimeout(timerId); requestGeneration.current++; };
    }
  }, [groupId, fetchData]);

  // Create event
  const createEvent = async (
    event: Omit<Event, 'id' | 'created_at' | 'updated_at' | 'is_cancelled'>,
    sendDiscordNotification: boolean
  ): Promise<Event | null> => {
    if (!isEventTypeAllowedForGame(event.event_type, gameSlug || 'aoc')) {
      const message = 'Invalid event type for this game';
      setError(message);
      throw new Error(message);
    }
    // Ensure game_slug is set
    const eventWithGame = {
      ...event,
      game_slug: gameSlug || 'aoc'
    };

    const payload = await callEventsApi<{ event?: Event }>({
      action: 'create_event',
      group_id: event.group_id,
      event: eventWithGame,
    }, 'create event');
    if (!payload.event?.id) throw new Error('Invalid event response');
    if (sendDiscordNotification) await notifySaved(payload.event.id);
    await fetchData();
    return payload.event;
  };

  const notifySaved = async (id: string, announcement = false) => {
    try {
      const result = await (announcement ? postAnnouncementNotification(id, gameSlug || 'aoc') : postEventNotification(id));
      if (result.skipped) showToast('info', t('webhooks.skippedNotice'));
    } catch (error) {
      console.error('Discord notification failed after saving:', error);
      showToast('warning', t('webhooks.savedWarning'), 10000);
    }
  };

  // Update event
  const updateEvent = async (id: string, updates: Partial<Event>) => {
    const currentEvent = events.find(event => event.id === id);
    if (updates.event_type !== undefined &&
      !isEventTypeAllowedForGame(updates.event_type, gameSlug || currentEvent?.game_slug || 'aoc', currentEvent?.event_type)) {
      const message = 'Invalid event type for this game';
      setError(message);
      throw new Error(message);
    }
    if (!groupId) throw new Error('Missing group id');
    const { created_by: _creator, group_id: _group, ...editable } = updates;
    await callEventsApi({
      action: 'update_event',
      group_id: groupId,
      id,
      updates: editable,
    }, 'update event');
    await fetchData();
  };

  // Cancel event
  const cancelEvent = async (id: string) => {
    if (!groupId) throw new Error('Missing group id');
    await callEventsApi({ action: 'cancel_event', group_id: groupId, id }, 'cancel event');
    await fetchData();
  };

  // Delete event
  const deleteEvent = async (id: string) => {
    if (!userId) {
      throw new Error('User not authenticated');
    }

    if (!groupId) throw new Error('Missing group id');
    await callEventsApi({ action: 'delete_event', group_id: groupId, id }, 'delete event');
    await fetchData();
  };

  // Set RSVP
  const setRsvp = async (
    eventId: string,
    status: RsvpStatus,
    role?: EventRole | null,
    characterId?: string,
    targetUserId?: string,
    note?: string
  ) => {
    if (!userId) throw new Error('User not authenticated');
    if (!groupId) throw new Error('Missing group id');
    const payload = await callEventsApi<{ status?: RsvpStatus }>({
      action: 'set_rsvp',
      group_id: groupId,
      event_id: eventId,
      status,
      role: role || null,
      character_id: characterId || null,
      target_user_id: targetUserId || null,
      note: note || null,
    }, 'set RSVP');
    if (!payload.status || !['attending', 'maybe', 'declined', 'waitlisted'].includes(payload.status)) {
      throw new Error('Invalid RSVP response');
    }
    await fetchData();
    return payload.status;
  };

  // Remove RSVP
  const removeRsvp = async (eventId: string) => {
    if (!userId) return;
    if (!groupId) throw new Error('Missing group id');
    await callEventsApi({ action: 'remove_rsvp', group_id: groupId, event_id: eventId }, 'remove RSVP');
    await fetchData();
  };

  const removeGuestRsvp = async (eventId: string, guestId: string) => {
    if (!groupId) throw new Error('Missing group id');
    await callEventsApi(
      { action: 'remove_guest_rsvp', group_id: groupId, event_id: eventId, guest_id: guestId },
      'remove guest RSVP'
    );
    await fetchData();
  };

  // Create announcement
  const createAnnouncement = async (
    announcement: Omit<Announcement, 'id' | 'created_at' | 'updated_at'>,
    sendDiscordNotification: boolean
  ) => {
    const payload = await callEventsApi<{ announcement?: Announcement }>({
      action: 'create_announcement',
      group_id: announcement.group_id,
      announcement,
    }, 'create announcement');
    if (!payload.announcement?.id) throw new Error('Invalid announcement response');
    if (sendDiscordNotification) await notifySaved(payload.announcement.id, true);
    await fetchData();
  };

  // Update announcement
  const updateAnnouncement = async (id: string, updates: Partial<Announcement>) => {
    if (!groupId) throw new Error('Missing group id');
    const { created_by: _creator, group_id: _group, ...editable } = updates;
    await callEventsApi({
      action: 'update_announcement',
      group_id: groupId,
      id,
      updates: editable,
    }, 'update announcement');
    await fetchData();
  };

  // Delete announcement
  const deleteAnnouncement = async (id: string) => {
    if (!groupId) throw new Error('Missing group id');
    await callEventsApi({ action: 'delete_announcement', group_id: groupId, id }, 'delete announcement');
    await fetchData();
  };

  return {
    events,
    announcements,
    loading,
    error,
    createEvent,
    updateEvent,
    cancelEvent,
    deleteEvent,
    setRsvp,
    removeRsvp,
    removeGuestRsvp,
    createAnnouncement,
    updateAnnouncement,
    deleteAnnouncement,
    refresh: fetchData,
  };
}
