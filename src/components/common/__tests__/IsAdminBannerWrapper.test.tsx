import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { IsAdminBannerWrapper } from '../IsAdminBannerWrapper';

(globalThis as unknown as { React: typeof React }).React = React;

let mockUser: { id: string } | null = { id: 'admin-user' };

jest.mock('@/components/auth/AuthProvider', () => ({
  useAuthContext: () => ({ user: mockUser }),
}));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn(), auth: { getSession: jest.fn() } } }));
jest.mock('@/components/common/MigrationBanner', () => ({
  MigrationBanner: ({ isAdmin, initialUnapplied }: { isAdmin: boolean; initialUnapplied?: string[] }) => (
    <div data-testid="migration-banner" data-admin={String(isAdmin)} data-unapplied={initialUnapplied?.join(',') ?? ''} />
  ),
}));

import { supabase } from '@/lib/supabase';

const mockFrom = jest.mocked(supabase.from) as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { id: 'admin-user' };
  mockFrom.mockReset();
  global.fetch = jest.fn().mockResolvedValue({
    ok: true, status: 200, json: async () => ({ unapplied: ['001_pending.sql'] }),
  }) as never;
});

it('loads admin status and migration data through the shared authenticated API client', async () => {
  render(<IsAdminBannerWrapper />);

  await waitFor(() => expect(screen.getByTestId('migration-banner')).toHaveAttribute('data-admin', 'true'));
  expect(screen.getByTestId('migration-banner')).toHaveAttribute('data-unapplied', '001_pending.sql');
  expect(global.fetch).toHaveBeenCalledWith('/api/migration-status', expect.objectContaining({
    credentials: 'include',
    cache: 'no-store',
  }));
  expect(supabase.from).not.toHaveBeenCalled();
});

it('keeps the banner hidden when the API denies admin access', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 }) as never;
  render(<IsAdminBannerWrapper />);

  await waitFor(() => expect(screen.getByTestId('migration-banner')).toHaveAttribute('data-admin', 'false'));
});

it('does not request standalone status for signed-out users', async () => {
  mockUser = null;
  render(<IsAdminBannerWrapper />);

  expect(screen.getByTestId('migration-banner')).toHaveAttribute('data-admin', 'false');
  expect(global.fetch).not.toHaveBeenCalled();
});
