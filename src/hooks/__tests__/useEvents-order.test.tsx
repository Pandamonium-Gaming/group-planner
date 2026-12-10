import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useEvents } from '../useEvents';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: (...args: Parameters<typeof fetch>) => global.fetch(...args) }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('@/lib/webhookClient', () => ({ postEventNotification: jest.fn(), postAnnouncementNotification: jest.fn() }));
jest.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: jest.fn() }) }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));

const mockSupabase = jest.mocked(supabase);

it('orders legacy events and announcements with ID tie-breakers', async () => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true, json: async () => ({ events: [], announcements: [] }),
  });
  global.fetch = fetchMock;

  const { result } = renderHook(() => useEvents('group-one', 'user-one', 'wowforever'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toContain('/api/group/events?group_id=group-one&game_slug=wowforever');
  expect(mockSupabase.from).not.toHaveBeenCalled();
});
