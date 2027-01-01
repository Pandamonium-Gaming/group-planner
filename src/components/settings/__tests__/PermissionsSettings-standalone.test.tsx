import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PermissionsSettings } from '../PermissionsSettings';
jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ session: null }) }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/components/ui/Skeleton', () => ({ SkeletonCard: () => null }));
const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });
it('inherits nullable/missing defaults and saves explicit dedicated permissions without metadata', async () => {
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ permissions: [
    { role: 'officer', events_manage_rsvps: null, id: 'metadata' },
    { role: 'member', events_manage_rsvps: true },
  ] }) }).mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
  render(<PermissionsSettings groupId="local-group" userRole="admin" />);
  const permission = await screen.findByRole('checkbox', { name: /permissions.events_manage_rsvps.name/ });
  expect(permission).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Officer/ }));
  expect(screen.getByRole('checkbox', { name: /permissions.events_manage_rsvps.name/ })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: /Member/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /permissions.events_manage_rsvps.name/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Permissions' }));
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  const sent = JSON.parse(mockFetch.mock.calls[1][1].body);
  expect(sent.rolePermissions.member.events_manage_rsvps).toBe(false);
  expect(sent.rolePermissions.officer.events_manage_rsvps).toBe(true);
  expect(sent.rolePermissions.officer.id).toBeUndefined();
  expect(mockFetch.mock.calls[1][1].headers.Authorization).toBeUndefined();
});

it('shows unsupported Supabase permission changes as failed saves', async () => {
  mockFetch
    .mockResolvedValueOnce({ ok: true, json: async () => ({ permissions: [] }) })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: 'These permissions cannot be saved with the Supabase backend: events_manage_rsvps' }),
    });
  render(<PermissionsSettings groupId="legacy-group" userRole="admin" />);

  const permission = await screen.findByRole('checkbox', { name: /permissions.events_manage_rsvps.name/ });
  expect(permission).not.toBeChecked();
  fireEvent.click(permission);
  fireEvent.click(screen.getByRole('button', { name: 'Save Permissions' }));

  expect(await screen.findByText(/cannot be saved with the Supabase backend/)).toBeInTheDocument();
  expect(screen.queryByText('Permissions updated successfully!')).not.toBeInTheDocument();
  const payload = JSON.parse(mockFetch.mock.calls[1][1].body);
  expect(payload.rolePermissions.member.events_manage_rsvps).toBe(true);
});

it.each([
  { ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) },
  { ok: true, json: async () => ({}) },
])('shows failed or malformed loads and disables saves instead of writing defaults', async response => {
  mockFetch.mockResolvedValue(response);
  render(<PermissionsSettings groupId="local-group" userRole="admin" />);
  const save = await screen.findByRole('button', { name: 'Save Permissions' });
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
