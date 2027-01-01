import { act, renderHook, waitFor } from '@testing-library/react';
import { useEvents } from '../useEvents';
import { supabase } from '@/lib/supabase';
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/webhookClient', () => ({ postEventNotification: jest.fn(), postAnnouncementNotification: jest.fn() }));
jest.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: jest.fn() }) }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
const originalFetch = global.fetch;
const mockFetch = jest.fn();
const payload = (id = 'event-one') => ({ events: [{ id, event_rsvps: [
  { id: 'one', user_id: 'signed-user', status: 'waitlisted', role: 'tank' },
], guest_event_rsvps: [{ id: 'guest', status: 'maybe', role: 'tank' }] }], announcements: [], current_user_id: 'signed-user' });
beforeEach(() => {
  jest.clearAllMocks();
  mockFetch.mockReset();
  global.fetch = mockFetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});
it('uses signed API identity and computes guest/member waitlist counts without treating guests as confirmed', async () => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => payload() });
  const { result } = renderHook(() => useEvents('group-one', 'stale-browser-id', 'wowforever'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.events[0].user_rsvp?.user_id).toBe('signed-user');
  expect(result.current.events[0].rsvp_counts).toEqual({ attending: 0, maybe: 1, declined: 0, waitlisted: 1 });
  expect(result.current.events[0].role_counts.tank.attending).toBe(0);
  expect(supabase.from).not.toHaveBeenCalled();
});
it('returns actual saved status and posts scoped target signup, guest removal and edits without rewriting creators', async () => {
  mockFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
    ({ ok: true, json: async () => init?.method === 'POST' ? { success: true, status: 'waitlisted' } : payload() }));
  const { result } = renderHook(() => useEvents('group-one', 'signed-user', 'wowforever'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => {
    expect(await result.current.setRsvp('event-one', 'attending', 'tank', 'character', 'target-user', 'note')).toBe('waitlisted');
    await result.current.removeGuestRsvp('event-one', 'guest');
    await result.current.updateEvent('event-one', { title: 'Edited', created_by: 'browser', group_id: 'group-one' });
    await result.current.updateAnnouncement('announcement', { title: 'Edited', created_by: 'browser' });
  });
  const mutations = mockFetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
  expect(mutations[0]).toMatchObject({ group_id: 'group-one', target_user_id: 'target-user', character_id: 'character', note: 'note' });
  expect(mutations[1]).toMatchObject({ action: 'remove_guest_rsvp', guest_id: 'guest' });
  expect(mutations[2].updates).toEqual({ title: 'Edited' });
  expect(mutations[3].updates).toEqual({ title: 'Edited' });
  expect(supabase.from).not.toHaveBeenCalled();
});
it('clears stale private data on failure and rejects malformed success responses without remote fallback', async () => {
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => payload() })
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: 'Permission revoked' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  const { result } = renderHook(() => useEvents('group-one', 'signed-user'));
  await waitFor(() => expect(result.current.events).toHaveLength(1));
  await act(async () => { await result.current.refresh(); });
  expect(result.current.error).toBe('Permission revoked');
  expect(result.current.events).toEqual([]);
  await act(async () => { await result.current.refresh(); });
  expect(result.current.error).toBe('Invalid event response');
  expect(supabase.from).not.toHaveBeenCalled();
});
it('rejects malformed RSVP and announcement success responses instead of claiming a signup succeeded', async () => {
  mockFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
    ({ ok: true, json: async () => init?.method === 'POST' ? {} : payload() }));
  const { result } = renderHook(() => useEvents('group-one', 'signed-user'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => {
    await expect(result.current.setRsvp('event-one', 'attending')).rejects.toThrow('Invalid RSVP response');
    await expect(result.current.createAnnouncement({ group_id: 'group-one', created_by: 'signed-user',
      title: 'Local', content: 'Local content', is_pinned: false }, false)).rejects.toThrow('Invalid announcement response');
  });
});
it('does not retry remotely when fetch is unavailable and ignores a late previous-group response', async () => {
  let resolve!: (response: unknown) => void;
  mockFetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValue({ ok: true, json: async () => payload('new-event') });
  const { result, rerender } = renderHook(({ group }) => useEvents(group, 'signed-user'), { initialProps: { group: 'old-group' } });
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
  rerender({ group: 'new-group' });
  await waitFor(() => expect(result.current.events[0]?.id).toBe('new-event'));
  await act(async () => { resolve({ ok: true, json: async () => payload('stale-event') }); });
  expect(result.current.events[0]?.id).toBe('new-event');
  Reflect.deleteProperty(global, 'fetch');
  await act(async () => { await result.current.refresh(); });
  expect(result.current.events).toEqual([]);
  expect(result.current.error).toBeTruthy();
  expect(supabase.from).not.toHaveBeenCalled();
});
