import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { AchievementAdminPanel } from '../AchievementAdminPanel';

jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(apiFetch).mockResolvedValue({ ok: true, json: async () => ({ success: true }) } as Response);
  jest.spyOn(window, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('syncs achievements through the shared authenticated API and refreshes the view', async () => {
  const onRefresh = jest.fn().mockResolvedValue(undefined);
  render(<AchievementAdminPanel achievements={[]} groupId="group-one" onRefresh={onRefresh} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sync Achievements' }));

  await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(
    '/api/group/achievements/sync',
    expect.objectContaining({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ action: 'sync', group_id: 'group-one', clanId: 'group-one' }),
    }),
  ));
  await waitFor(() => expect(onRefresh).toHaveBeenCalled());
});

it('reports API failures and does not refresh achievement data', async () => {
  jest.mocked(apiFetch).mockResolvedValue({
    ok: false,
    json: async () => ({ error: 'Forbidden' }),
  } as Response);
  const onRefresh = jest.fn().mockResolvedValue(undefined);
  render(<AchievementAdminPanel achievements={[]} groupId="group-one" onRefresh={onRefresh} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sync Achievements' }));

  await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Error syncing achievements: Forbidden'));
  expect(onRefresh).not.toHaveBeenCalled();
});
