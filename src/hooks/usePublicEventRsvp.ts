import { useAuthContext } from '@/components/auth/AuthProvider';
import { apiFetch } from '@/lib/apiFetch';
import type { EventRole, EventWithRsvps, RsvpStatus } from '@/lib/events';

export function usePublicEventRsvp() {
  const { user } = useAuthContext();

  const rsvp = async (event: EventWithRsvps, status: RsvpStatus, role?: EventRole | null) => {
    if (!user?.id) throw new Error('You must be signed in to RSVP as a member');
    const params = new URLSearchParams({ group_id: event.group_id, game_slug: event.game_slug || 'aoc' });
    const rosterResponse = await apiFetch(`/api/group/events?${params}`, {
      credentials: 'include',
      cache: 'no-store',
    });
    const rosterPayload = await rosterResponse.json() as {
      error?: string;
      details?: string;
      events?: Array<{ id: string; event_rsvps?: Array<{ user_id: string; character_id: string | null; note: string | null }> }>;
    };
    if (!rosterResponse.ok) {
      throw new Error(rosterPayload.details || rosterPayload.error || `Failed to load event (${rosterResponse.status})`);
    }
    const roster = rosterPayload.events?.find(row => row.id === event.id)?.event_rsvps;
    if (!Array.isArray(roster)) throw new Error('Invalid event response');
    const previous = roster.find(row => row.user_id === user.id);
    if (previous && ((previous.note !== null && typeof previous.note !== 'string') ||
      (previous.character_id !== null && typeof previous.character_id !== 'string'))) {
      throw new Error('Invalid RSVP response');
    }
    const response = await apiFetch('/api/group/events', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'set_rsvp',
        group_id: event.group_id,
        event_id: event.id,
        status,
        role: role || null,
        character_id: previous?.character_id ?? null,
        note: previous?.note ?? null,
      }),
    });
    const payload = await response.json() as { status?: unknown; error?: string; details?: string };
    if (!response.ok) {
      throw new Error(payload.details || payload.error || `Failed to set RSVP (${response.status})`);
    }
    if (payload.status !== 'attending' && payload.status !== 'maybe' &&
        payload.status !== 'declined' && payload.status !== 'waitlisted') {
      throw new Error('Invalid RSVP response');
    }
    return payload.status;
  };

  return { userId: user?.id || '', rsvp };
}
