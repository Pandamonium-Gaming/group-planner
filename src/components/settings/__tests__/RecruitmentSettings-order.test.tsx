import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { supabase } from '@/lib/supabase';
import { RecruitmentSettings } from '../RecruitmentSettings';

jest.mock('@/contexts/LanguageContext', () => {
  const t = (key: string) => key;
  return { useLanguage: () => ({ t }) };
});
jest.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ loading: false, hasPermission: () => true }),
}));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockApiFetch = jest.mocked(apiFetch);
const mockSupabase = jest.mocked(supabase);

it('loads the recruitment overview through the application API without direct Supabase access', async () => {
  mockApiFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      settings: {
        is_public: true,
        recruitment_open: true,
        approval_required: true,
        default_role: 'trial',
        recruitment_message: null,
        public_description: null,
      },
      applications: [],
    }),
  } as Response);

  render(<RecruitmentSettings groupId="group-one" groupSlug="group-one" />);

  await waitFor(() => expect(mockApiFetch).toHaveBeenCalledWith(
    '/api/group/settings?group_id=group-one&view=recruitment_overview',
    expect.objectContaining({ method: 'GET', cache: 'no-store' }),
  ));
  expect(mockSupabase.from).not.toHaveBeenCalled();
});
