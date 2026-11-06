import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { RecruitmentSettings } from '../RecruitmentSettings';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ loading: false, hasPermission: () => true }),
}));
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);

it('orders legacy recruitment applications by creation time and then ID', async () => {
  const applicationOrders: Array<[string, { ascending?: boolean }]> = [];
  mockSupabase.from.mockImplementation((table: string) => {
    if (table === 'groups') {
      const query = { select: jest.fn(), eq: jest.fn(), single: jest.fn() };
      query.select.mockReturnValue(query);
      query.eq.mockReturnValue(query);
      query.single.mockResolvedValue({
        data: {
          is_public: true,
          recruitment_open: true,
          approval_required: true,
          default_role: 'trial',
          recruitment_message: null,
          public_description: null,
        },
        error: null,
      });
      return query as never;
    }

    const query = {
      select: jest.fn(),
      eq: jest.fn(),
      order: jest.fn(),
      then: (resolve: (result: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.order.mockImplementation((column: string, options: { ascending?: boolean }) => {
      applicationOrders.push([column, options]);
      return query;
    });
    return query as never;
  });

  render(<RecruitmentSettings groupId="group-one" groupSlug="group-one" />);

  await waitFor(() => expect(applicationOrders).toHaveLength(2));
  expect(applicationOrders).toEqual([
    ['created_at', { ascending: false }],
    ['id', { ascending: true }],
  ]);
});
