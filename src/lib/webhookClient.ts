import { apiFetch } from './apiFetch';

export async function postEventNotification(eventId: string, repost = false) {
  return postNotification({ event_id: eventId, repost });
}

export async function postAnnouncementNotification(announcementId: string, gameSlug: string) {
  return postNotification({ announcement_id: announcementId, game_slug: gameSlug });
}

async function postNotification(body: { event_id: string; repost: boolean } | { announcement_id: string; game_slug: string }) {
  const response = await apiFetch('/api/group/events/notify', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Discord notification failed (${response.status})`);
  return result as { success?: boolean; skipped?: boolean };
}
