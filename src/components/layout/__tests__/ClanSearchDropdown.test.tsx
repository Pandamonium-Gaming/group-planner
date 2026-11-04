import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ClanSearchDropdown } from '../ClanSearchDropdown';

(globalThis as unknown as { React: typeof React }).React = React;

jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: jest.fn() }));
jest.mock('@/lib/supabase', () => ({
  supabase: { from: jest.fn() },
}));

import { getClientAuthStack } from '@/lib/authStack';
import { supabase } from '@/lib/supabase';

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getClientAuthStack).mockReturnValue('v2');
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ groups: [{ id: 'group-id', name: 'Example Guild', slug: 'example' }] }),
  }) as never;
});

it('uses the app-owned public groups search endpoint in v2', async () => {
  const onSelect = jest.fn();
  render(<ClanSearchDropdown onSelect={onSelect} />);

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Example' } });
  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/groups/public?q=Example', { cache: 'no-store' }));
  fireEvent.click(await screen.findByRole('button', { name: /Example Guild/ }));

  expect(onSelect).toHaveBeenCalledWith({ id: 'group-id', name: 'Example Guild', slug: 'example' });
  expect(supabase.from).not.toHaveBeenCalled();
});

it('retains the direct Supabase search for v1', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  const ilike = jest.fn().mockResolvedValue({ data: [], error: null });
  const limit = jest.fn().mockResolvedValue({ data: [], error: null });
  ilike.mockReturnValue({ limit });
  const select = jest.fn(() => ({ ilike }));
  jest.mocked(supabase.from).mockReturnValue({ select } as never);
  render(<ClanSearchDropdown onSelect={jest.fn()} />);

  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Example' } });
  await waitFor(() => expect(supabase.from).toHaveBeenCalledWith('groups'));
  expect(ilike).toHaveBeenCalledWith('name', '%Example%');
  expect(global.fetch).not.toHaveBeenCalled();
});
