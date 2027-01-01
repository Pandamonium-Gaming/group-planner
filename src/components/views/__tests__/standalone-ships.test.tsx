import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShipsView } from '../ShipsView';
import { FleetView } from '../FleetView';
import { CharacterForm } from '@/components/characters/CharacterForm';
import { supabase } from '@/lib/supabase';
import { syncSubscriberShips } from '@/lib/subscriberShips';

jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn(), auth: { getSession: jest.fn() } } }));
jest.mock('@/lib/subscriberShips', () => ({ syncSubscriberShips: jest.fn() }));
jest.mock('@/components/game-specific/SubscriberIcons', () => ({
  CenturionSVG: () => null, ImperatorSVG: () => null, CenturionStarSVG: () => null, ImperatorStarSVG: () => null,
}));
jest.mock('@/components/ui/ConfirmDialog', () => ({
  ConfirmDialog: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) =>
    isOpen ? <button onClick={onConfirm}>Confirm ship deletion</button> : null,
}));

const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it.each(['fleet', 'ships'] as const)('shows failed %s overview requests without querying Supabase', async view => {
  mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'Local ships API unavailable' }) });
  if (view === 'fleet') render(<FleetView characters={[]} userId="user-1" canManage={false} groupId="group-1" />);
  else render(<ShipsView characters={[]} userId="user-1" canManage={false} groupId="group-1" gameSlug="starcitizen" />);
  expect(await screen.findByText('Local ships API unavailable')).toBeInTheDocument();
  expect(supabase.from).not.toHaveBeenCalled();
  expect(supabase.auth.getSession).not.toHaveBeenCalled();
});

it.each(['fleet', 'ships'] as const)('loads an empty %s overview from the local API without remote clients', async view => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ characters: [], ships: [], ownCharacterIds: [] }) });
  if (view === 'fleet') render(<FleetView characters={[]} userId="user-1" canManage={false} groupId="group-1" />);
  else render(<ShipsView characters={[]} userId="user-1" canManage={false} groupId="group-1" gameSlug="starcitizen" />);
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
  await screen.findByText(view === 'fleet' ? 'fleet.title' : 'ships.overview');
  expect(supabase.from).not.toHaveBeenCalled();
});

it('keeps subscriber resync failures visible and never invokes the remote utility', async () => {
  mockFetch.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'Subscriber ship data is unavailable for this month' }) });
  render(<CharacterForm initialData={{ name: 'Local pilot', subscriber_tier: 'centurion' }}
    isEditing characterId="character-1" gameSlug="starcitizen"
    group={{ id: 'group-1', name: 'Local group', slug: 'local', created_at: '' }}
    onSubmit={jest.fn()} onCancel={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Re-sync Subscriber Ships' }));
  expect(await screen.findByText('Subscriber ship data is unavailable for this month')).toBeInTheDocument();
  expect(syncSubscriberShips).not.toHaveBeenCalled();
  expect(supabase.from).not.toHaveBeenCalled();
  expect(screen.queryByText(/Ships Updated!/)).not.toBeInTheDocument();
});

it('uses the server-confirmed month after subscriber resync', async () => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, subscriber_ships_month: '2026-02' }) });
  render(<CharacterForm initialData={{ name: 'Local pilot', subscriber_tier: 'centurion' }}
    isEditing characterId="character-1" gameSlug="starcitizen"
    group={{ id: 'group-1', name: 'Local group', slug: 'local', created_at: '' }}
    onSubmit={jest.fn()} onCancel={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Re-sync Subscriber Ships' }));
  expect(await screen.findByText('2026-02')).toBeInTheDocument();
  expect(syncSubscriberShips).not.toHaveBeenCalled();
});

it.each(['add', 'delete'] as const)('shows failed hangar %s operations without remote writes', async action => {
  const character = { id: 'character-1', name: 'Local pilot', game_slug: 'starcitizen', user_id: 'user-1', is_main: true };
  mockFetch.mockImplementation(async (_input: string, init?: RequestInit) => {
    if (init?.method) return { ok: false, status: 403, json: async () => ({ error: 'Local ship operation denied' }) };
    return { ok: true, json: async () => ({
      characters: [character], ownCharacterIds: [character.id],
      ships: action === 'delete' ? [{ id: 'ship-1', character_id: character.id, ship_id: '100i', ownership_type: 'pledged' }] : [],
    }) };
  });
  render(<FleetView characters={[]} userId="user-1" canManage groupId="group-1" />);
  if (action === 'add') {
    fireEvent.click((await screen.findAllByRole('button', { name: 'fleet.addShip' }))[0]);
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: character.id } });
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: '100i' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Ship' }));
  } else {
    fireEvent.click(await screen.findByTitle('Remove ship'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm ship deletion' }));
  }
  expect(await screen.findByText('Local ship operation denied')).toBeInTheDocument();
  expect(supabase.from).not.toHaveBeenCalled();
  const write = mockFetch.mock.calls.find(([, init]) => init?.method);
  expect(write?.[1].method).toBe(action === 'add' ? 'POST' : 'DELETE');
  expect(JSON.parse(write?.[1].body)).toMatchObject({ group_id: 'group-1' });
});
import React from 'react';
import '@testing-library/jest-dom';
