import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GroupDiscordSettings } from '../GroupDiscordSettings';
import { ClanSettings } from '../ClanSettings';
import { GameRecruitmentSettings } from '../GameRecruitmentSettings';
import { RecruitmentSettings } from '../RecruitmentSettings';
import { GameRankSettings } from '../GameRankSettings';
import type { Clan } from '@/lib/types';
import { supabase } from '@/lib/supabase';
import { getClientAuthStack } from '@/lib/authStack';

jest.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: translate }) }));
jest.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ loading: false, hasPermission: () => true }) }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: jest.fn() }));
jest.mock('@/lib/supabase', () => ({
  supabase: {
    from: jest.fn(),
    auth: { getSession: jest.fn().mockResolvedValue({ data: { session: { access_token: 'legacy-token' } }, error: null }) },
  },
}));
jest.mock('@/lib/discord', () => ({ testDiscordWebhook: jest.fn() }));
jest.mock('@/components/ui/Skeleton', () => ({ Skeleton: () => null }));
const translate = (key: string) => key;
const originalFetch = global.fetch;
const fetchMock = jest.fn();
const group: Clan = { id: 'group-one', name: 'Local', slug: 'local', created_at: '2026-01-01', wowforever_custom_ranks: [] };
const renderers = [
  ['group Discord', () => <GroupDiscordSettings groupId="group-one" currentWebhookUrl="https://discord.com/api/webhooks/123/stale-token" />, 'discord.saveSettings'],
  ['game Discord', () => <ClanSettings groupId="group-one" gameSlug="wowforever" currentWowForeverWebhookUrl="https://discord.com/api/webhooks/123/stale-token" />, 'discord.saveSettings'],
  ['game recruitment', () => <GameRecruitmentSettings groupId="group-one" gameSlug="wowforever" />, 'recruitment.saveSettings'],
  ['group recruitment', () => <RecruitmentSettings groupId="group-one" groupSlug="local" />, 'recruitment.saveSettings'],
  ['game ranks', () => <GameRankSettings groupId="group-one" gameSlug="wowforever" group={group} />, 'Save Rank Settings'],
] as const;
const response = (fields: Record<string, unknown>) => ({ ok: true, json: async () => ({ fields }) });

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  jest.mocked(getClientAuthStack).mockReturnValue('v2');
  global.fetch = fetchMock;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it.each(renderers)('%s surfaces a failed v2 read, disables saving and never retries remotely', async (_label, component, button) => {
  fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) });
  render(component());
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await waitFor(() => expect(console.error).toHaveBeenCalled());
  expect(screen.getByText(/Failed to load|recruitment.loadError/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: button })).toBeDisabled();
  expect(screen.queryByDisplayValue(/stale-token/)).not.toBeInTheDocument();
  expect(supabase.from).not.toHaveBeenCalled();
});

it.each(renderers)('%s does not fall back when fetch is unavailable', async (_label, component) => {
  // Simulate an unavailable browser API without changing the configured auth stack.
  Reflect.deleteProperty(global, 'fetch');
  render(component());
  await waitFor(() => expect(console.error).toHaveBeenCalled());
  expect(supabase.from).not.toHaveBeenCalled();
});

it('keeps API Discord values rather than overwriting them with delayed props, and displays failed saves', async () => {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return { ok: false, status: 409, json: async () => ({ error: 'Save rejected' }) };
    return response(Object.fromEntries(['aoc', 'sc', 'ror', 'wowforever'].flatMap(prefix =>
      ['webhook_url', 'events_webhook_url', 'announcement_role_id', 'events_role_id'].map(field =>
        [`${prefix}_${field}`, prefix === 'wowforever' && field === 'webhook_url' ? 'https://discord.com/api/webhooks/123/server-token' : null]))));
  });
  render(<ClanSettings groupId="group-one" gameSlug="wowforever" currentWowForeverWebhookUrl="https://discord.com/api/webhooks/123/stale-token" />);
  expect(await screen.findByDisplayValue('https://discord.com/api/webhooks/123/server-token')).toBeInTheDocument();
  const save = screen.getByRole('button', { name: 'discord.saveSettings' });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  expect(await screen.findByText('Save rejected')).toBeInTheDocument();
  const sent = JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')[1].body);
  expect(sent.changes.wowforever_webhook_url).toBe('https://discord.com/api/webhooks/123/server-token');
  expect(supabase.from).not.toHaveBeenCalled();
});

it('loads WoW recruitment fields, posts only their settings and retains errors', async () => {
  fetchMock.mockResolvedValueOnce(response({ wowforever_recruitment_open: true, wowforever_recruitment_message: 'Local message', wowforever_public_description: null }))
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: 'Permission revoked' }) });
  render(<GameRecruitmentSettings groupId="group-one" gameSlug="wowforever" />);
  expect(await screen.findByDisplayValue('Local message')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'recruitment.saveSettings' }));
  expect(await screen.findByText('Permission revoked')).toBeInTheDocument();
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).changes).toEqual({
    wowforever_recruitment_open: true, wowforever_recruitment_message: 'Local message', wowforever_public_description: null,
  });
  expect(supabase.from).not.toHaveBeenCalled();
});

it('rejects malformed success responses rather than saving defaults', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ fields: {} }) });
  render(<GroupDiscordSettings groupId="group-one" />);
  expect(await screen.findByText('Invalid settings response')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'discord.saveSettings' })).toBeDisabled();
});

it('rejects incomplete recruitment overview responses rather than enabling a default save', async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ settings: {}, applications: [] }) });
  render(<RecruitmentSettings groupId="group-one" groupSlug="local" />);
  expect(await screen.findByText('recruitment.loadError')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'recruitment.saveSettings' })).toBeDisabled();
  expect(supabase.from).not.toHaveBeenCalled();
});

it('reads rank configuration from the API and saves ordered ranks rather than stale props', async () => {
  fetchMock.mockResolvedValueOnce(response({ wowforever_ranks_enabled: true, wowforever_custom_ranks: [{ id: 'leader', name: 'Leader', hierarchy: 1 }] }))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
  render(<GameRankSettings groupId="group-one" gameSlug="wowforever" group={group} />);
  expect(await screen.findByDisplayValue('Leader')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save Rank Settings' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).changes).toEqual({
    wowforever_ranks_enabled: true, wowforever_custom_ranks: [{ id: 'leader', name: 'Leader', hierarchy: 1 }],
  });
  expect(supabase.from).not.toHaveBeenCalled();
});

it('saves rank settings through the authenticated API for v1', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  fetchMock.mockResolvedValueOnce(response({ wowforever_ranks_enabled: false, wowforever_custom_ranks: [] }))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
  render(<GameRankSettings groupId="group-one" gameSlug="wowforever" group={group} />);
  const save = await screen.findByRole('button', { name: 'Save Rank Settings' });
  fireEvent.click(save);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  const [, requestOptions] = fetchMock.mock.calls[1];
  expect(requestOptions.method).toBe('POST');
  expect(new Headers(requestOptions.headers).get('Authorization')).toBe('Bearer legacy-token');
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).changes).toEqual({
    wowforever_ranks_enabled: false, wowforever_custom_ranks: [],
  });
  expect(supabase.from).not.toHaveBeenCalled();
});

it('loads and saves game recruitment through the authenticated API for v1', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  fetchMock.mockResolvedValueOnce(response({
    wowforever_recruitment_open: true,
    wowforever_recruitment_message: 'Looking for raiders',
    wowforever_public_description: 'Casual progression guild',
  })).mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
  render(<GameRecruitmentSettings groupId="group-one" gameSlug="wowforever" />);

  expect(await screen.findByDisplayValue('Looking for raiders')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'recruitment.saveSettings' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).changes).toEqual({
    wowforever_recruitment_open: true,
    wowforever_recruitment_message: 'Looking for raiders',
    wowforever_public_description: 'Casual progression guild',
  });
  expect(supabase.from).not.toHaveBeenCalled();
});
