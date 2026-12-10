import { act, renderHook, waitFor } from '@testing-library/react';
import { useGroupData } from '../useGroupData';
import type { WowSkill } from '@/games/wowforever/config/skills';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: (...args: Parameters<typeof fetch>) => global.fetch(...args) }));

it('keeps a failed character save in the form without changing group-loading state', async () => {
  const group = { id: 'group-1', slug: 'test-group', name: 'Test Group' };
  const databaseError = {
    message: 'Failed to create character',
  };
  const fetchMock = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/api/groups/by-slug')) return { ok: true, json: async () => ({ group }) };
    if (url.includes('/api/auth/session')) {
      return { ok: true, json: async () => ({ authenticated: true, user: { id: 'trial-user' } }) };
    }
    if (init?.method === 'POST') {
      return { ok: false, status: 500, json: async () => ({ error: databaseError.message }) };
    }
    return { ok: true, json: async () => ({ members: [] }) };
  });
  const originalFetch = global.fetch;
  global.fetch = fetchMock;
  try {
    const { result } = renderHook(() => useGroupData('test-group', 'wowforever'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.group).toEqual(group);
    await act(async () => {
      await expect(result.current.addCharacter({ name: 'Trial character' })).rejects.toThrow(databaseError.message);
    });
    expect(JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')?.[1].body as string))
      .toMatchObject({
        action: 'create_character',
        group_id: group.id,
        game_slug: 'wowforever',
        character: { user_id: 'trial-user', name: 'Trial character' },
      });
    expect(result.current.error).toBeNull();
    expect(result.current.group).toEqual(group);
    expect(result.current.loading).toBe(false);
  } finally {
    global.fetch = originalFetch;
  }
});

it('sends and validates skills through the member API without changing unrelated fields', async () => {
  const group = { id: 'group-1', slug: 'test-group', name: 'Test Group' };
  const character = { id: 'character-1', group_id: group.id, user_id: 'trial-user',
    game_slug: 'wowforever', name: 'Aster', professions: [], wow_profession_1: 'Alchemy', wow_profession_2: 'Mining' };
  const skills: WowSkill[] = [
    { name: 'Fishing', category: 'secondary', rank: null, current: 0, max: 75 },
    { name: 'Swords', category: 'weapon', rank: null, current: 12, max: 50 },
  ];
  const fetchMock = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/api/groups/by-slug')) return { ok: true, json: async () => ({ group }) };
    if (url.includes('/api/auth/session')) return { ok: true, json: async () => ({ authenticated: true, user: { id: 'trial-user' } }) };
    if (init?.method === 'POST') return { ok: true, json: async () => ({ success: true, character: { id: 'new-character' } }) };
    return { ok: true, json: async () => ({ members: [character] }) };
  });
  const originalFetch = global.fetch;
  global.fetch = fetchMock;
  try {
    const { result } = renderHook(() => useGroupData('test-group', 'wowforever'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.addCharacter({ name: 'New character', wow_profession_1: 'Alchemy',
        wow_profession_2: 'Mining', wow_skills: skills });
      await result.current.updateCharacter('character-1', { wow_skills: skills });
      await result.current.updateCharacter('character-1', { name: 'Renamed' });
    });
    const mutations = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(init.body as string));
    expect(mutations[0]).toMatchObject({ action: 'create_character', character: {
      wow_skills: skills, wow_profession_1: 'Alchemy', wow_profession_2: 'Mining',
    } });
    expect(mutations[1]).toMatchObject({ action: 'update_character', changes: { wow_skills: skills } });
    expect(mutations[2]).toMatchObject({ action: 'update_character', changes: { name: 'Renamed' } });
    expect(mutations[2].changes).not.toHaveProperty('wow_skills');
    await act(async () => {
      await expect(result.current.updateCharacter('character-1', {
        is_main: true, wow_skills: [{ ...skills[0], current: 76 }],
      })).rejects.toThrow('Invalid WoW skill data');
    });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(3);
  } finally {
    global.fetch = originalFetch;
  }
});
