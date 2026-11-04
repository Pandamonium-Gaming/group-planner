import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { IsAdminBannerWrapper } from '../IsAdminBannerWrapper';

(globalThis as unknown as { React: typeof React }).React = React;

let mockUser: { id: string } | null = { id: 'admin-user' };

jest.mock('@/components/auth/AuthProvider', () => ({
  useAuthContext: () => ({ user: mockUser }),
}));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: jest.fn() }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('@/components/common/MigrationBanner', () => ({
  MigrationBanner: ({ isAdmin, initialUnapplied }: { isAdmin: boolean; initialUnapplied?: string[] }) => (
    <div data-testid="migration-banner" data-admin={String(isAdmin)} data-unapplied={initialUnapplied?.join(',') ?? ''} />
  ),
}));

import { getClientAuthStack } from '@/lib/authStack';
import { supabase } from '@/lib/supabase';

const mockFrom = jest.mocked(supabase.from) as jest.Mock;
const mockSelect = jest.fn();
const mockEq = jest.fn();
const mockOr = jest.fn();
const mockLimit = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { id: 'admin-user' };
  jest.mocked(getClientAuthStack).mockReturnValue('v2');
  global.fetch = jest.fn().mockResolvedValue({
    ok: true, status: 200, json: async () => ({ unapplied: ['001_pending.sql'] }),
  }) as never;
  mockFrom.mockReturnValue({ select: mockSelect });
  mockSelect.mockReturnValue({ eq: mockEq });
  mockEq.mockReturnValue({ or: mockOr });
  mockOr.mockReturnValue({ limit: mockLimit });
  mockLimit.mockResolvedValue({ data: [{ id: 'membership-id' }], error: null });
});

it('loads admin status and migration data from the authenticated v2 API', async () => {
  render(<IsAdminBannerWrapper />);

  await waitFor(() => expect(screen.getByTestId('migration-banner')).toHaveAttribute('data-admin', 'true'));
  expect(screen.getByTestId('migration-banner')).toHaveAttribute('data-unapplied', '001_pending.sql');
  expect(global.fetch).toHaveBeenCalledWith('/api/migration-status', { credentials: 'include', cache: 'no-store' });
  expect(supabase.from).not.toHaveBeenCalled();
});

it('keeps the existing v1 Supabase membership check', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  render(<IsAdminBannerWrapper />);

  await waitFor(() => expect(supabase.from).toHaveBeenCalledWith('group_members'));
  expect(mockEq).toHaveBeenCalledWith('user_id', 'admin-user');
  expect(global.fetch).not.toHaveBeenCalled();
});

it('does not request standalone status for signed-out users', async () => {
  mockUser = null;
  render(<IsAdminBannerWrapper />);

  expect(screen.getByTestId('migration-banner')).toHaveAttribute('data-admin', 'false');
  expect(global.fetch).not.toHaveBeenCalled();
});
