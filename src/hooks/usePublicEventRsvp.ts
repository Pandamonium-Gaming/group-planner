import { useAuthContext } from '@/components/auth/AuthProvider';
import { apiFetch } from '@/lib/apiFetch';
import type { EventRole, EventWithRsvps, RsvpStatus } from '@/lib/events';

export function usePublicEventRsvp() {
  const { user } = useAuthContext();

  const rsvp = async (event: EventWithRsvps, status: RsvpStatus, role?: EventRole | null) => {
    if (!user?.id) throw new Error('You must be signed in to RSVP as a member');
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
