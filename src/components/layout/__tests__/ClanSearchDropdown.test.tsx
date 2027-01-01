import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ClanSearchDropdown } from '../ClanSearchDropdown';
import { apiFetch } from '@/lib/apiFetch';

(globalThis as unknown as { React: typeof React }).React = React;

jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(apiFetch).mockResolvedValue({
    ok: true,
    json: async () => ({ groups: [{ id: 'group-id', name: 'Example Guild', slug: 'example' }] }),
  } as Response);
});

it('uses the app-owned public groups search endpoint', async () => {
  const onSelect = jest.fn();
  render(<ClanSearchDropdown onSelect={onSelect} />);

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Example' } });
  await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/groups/public?q=Example', { cache: 'no-store' }));
  fireEvent.click(await screen.findByRole('button', { name: /Example Guild/ }));

  expect(onSelect).toHaveBeenCalledWith({ id: 'group-id', name: 'Example Guild', slug: 'example' });
});

it('displays API errors without falling back to a remote query', async () => {
  jest.mocked(apiFetch).mockResolvedValue({
    ok: false,
    status: 500,
    json: async () => ({ error: 'Search unavailable' }),
  } as Response);
  render(<ClanSearchDropdown onSelect={jest.fn()} />);

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Example' } });
  await waitFor(() => expect(apiFetch).toHaveBeenCalled());
  expect(await screen.findByText('alliance.noClanResults')).toBeInTheDocument();
  expect(apiFetch).toHaveBeenCalledTimes(1);
});
