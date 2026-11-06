import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useEvents } from '../useEvents';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('@/lib/webhookClient', () => ({ postEventNotification: jest.fn(), postAnnouncementNotification: jest.fn() }));
jest.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: jest.fn() }) }));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));

const mockSupabase = jest.mocked(supabase);

it('orders legacy events and announcements with ID tie-breakers', async () => {
  const ordersByTable: Record<string, Array<[string, { ascending?: boolean }]>> = {};
  mockSupabase.from.mockImplementation((table: string) => {
    const query = {
      select: jest.fn(),
      eq: jest.fn(),
      gte: jest.fn(),
      order: jest.fn(),
      limit: jest.fn(),
      then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.gte.mockReturnValue(query);
    query.limit.mockReturnValue(query);
    query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
      (ordersByTable[table] ??= []).push([column, options]);
      return query;
    });
    return query as never;
  });

  const { result } = renderHook(() => useEvents('group-one', 'user-one', 'wowforever'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(ordersByTable).toEqual({
    events: [
      ['starts_at', { ascending: true }],
      ['id', { ascending: true }],
    ],
    announcements: [
      ['is_pinned', { ascending: false }],
      ['created_at', { ascending: false }],
      ['id', { ascending: true }],
    ],
  });
});
