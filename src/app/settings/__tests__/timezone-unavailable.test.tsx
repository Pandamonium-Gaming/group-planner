import React from 'react';
import { render, screen } from '@testing-library/react';
import SettingsPage from '../page';

(globalThis as { React?: typeof React }).React = React;

jest.mock('@/components/auth/AuthProvider', () => ({
  useAuthContext: () => ({
    user: { id: 'player' }, profile: { display_name: 'Player', timezone: null },
    loading: false, refresh: jest.fn(),
  }),
}));
jest.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', setLanguage: jest.fn(), t: (key: string) => key }),
  LANGUAGES: [],
}));
jest.mock('@/components/settings/SiteAdminLink', () => ({ SiteAdminLink: () => null }));
jest.mock('@/components/layout/Footer', () => ({ InlineFooter: () => null }));

it('warns and prevents saving fabricated profile defaults when the timezone is unavailable', () => {
  render(<SettingsPage />);
  expect(screen.getByText('event.timezoneUnavailable')).toBeInTheDocument();
  expect(screen.getByRole('combobox')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'settings.saveChanges' })).toBeDisabled();
});
