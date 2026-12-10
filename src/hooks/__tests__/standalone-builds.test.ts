import { act, renderHook, waitFor } from '@testing-library/react';
import { useBuilds } from '../useBuilds';
import { supabase } from '@/lib/supabase';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));
jest.mock('@/lib/auth', () => ({ getSession: jest.fn(() => { throw new Error('Remote session must not be used'); }) }));

const originalFetch = global.fetch;
const mockFetch = jest.fn();
const records = [
  { id: 'own', group_id: 'group-1', created_by: 'user-1', visibility: 'private', creator: { display_name: 'Me' } },
  { id: 'guild', group_id: 'group-1', created_by: 'user-2', visibility: 'guild', creator: { display_name: 'Other' } },
  { id: 'public', group_id: 'group-2', created_by: 'user-2', visibility: 'public', creator: { display_name: 'Other' } },
];
beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = mockFetch;
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ builds: records, current_user_id: 'user-1' }) });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it('uses real group_id and signed identity for group and personal collections', async () => {
  const { result } = renderHook(() => useBuilds('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.guildBuilds.map(row => row.id)).toEqual(['guild']);
  expect(result.current.myBuilds.map(row => row.id)).toEqual(['own']);
  expect(result.current.publicBuilds.map(row => row.id)).toEqual(['public']);
  expect(supabase.from).not.toHaveBeenCalled();
});

it('clears stale builds and shows an API failure without querying Supabase', async () => {
  const { result } = renderHook(() => useBuilds('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  mockFetch.mockResolvedValue({ ok: false, json: async () => ({ error: 'Local builds unavailable' }) });
  await act(async () => { await result.current.refresh(); });
  expect(result.current.builds).toEqual([]);
  expect(result.current.error).toBe('Local builds unavailable');
  expect(supabase.from).not.toHaveBeenCalled();
});

it('treats missing fetch as an explicit v2 error instead of using remote data', async () => {
  Reflect.deleteProperty(global, 'fetch');
  const { result } = renderHook(() => useBuilds('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBeTruthy();
  expect(supabase.from).not.toHaveBeenCalled();
});

it('rejects malformed read responses rather than reporting an empty success', async () => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
  const { result } = renderHook(() => useBuilds('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBe('Invalid builds response');
  await expect(result.current.getComments('build-1')).rejects.toThrow('Invalid comments response');
});

it.each(['create', 'update', 'delete', 'copy', 'like', 'unlike', 'add_comment', 'comments'] as const)(
  'propagates %s failures without remote retries', async action => {
    const { result } = renderHook(() => useBuilds('group-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockFetch.mockResolvedValue({ ok: false, json: async () => ({ error: 'Local build operation denied' }) });
    const operations = {
      create: () => result.current.createBuild({ name: 'Local', primary_archetype: 'fighter' }),
      update: () => result.current.updateBuild('build-1', { name: 'Changed' }),
      delete: () => result.current.deleteBuild('build-1'),
      copy: () => result.current.copyBuild('build-1'),
      like: () => result.current.likeBuild('build-1'),
      unlike: () => result.current.unlikeBuild('build-1'),
      add_comment: () => result.current.addComment('build-1', 'Comment', 'parent-1'),
      comments: () => result.current.getComments('build-1'),
    };
    await expect(operations[action]()).rejects.toThrow('Local build operation denied');
    expect(supabase.from).not.toHaveBeenCalled();
  }
);

it('uses local APIs for all successful mutations and comment reads', async () => {
  mockFetch.mockImplementation(async (_path: string, init?: RequestInit) => {
    if (init?.method === 'POST') return { ok: true, json: async () => ({ success: true, build: { id: 'new-build' } }) };
    if (_path.includes('comments_for')) return { ok: true, json: async () => ({ comments: [] }) };
    return { ok: true, json: async () => ({ builds: records, current_user_id: 'user-1' }) };
  });
  const { result } = renderHook(() => useBuilds('group-1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => {
    expect(await result.current.createBuild({ name: 'Local', primary_archetype: 'fighter' })).toBe('new-build');
    await result.current.updateBuild('build-1', { name: 'Changed' });
    await result.current.deleteBuild('build-1');
    expect(await result.current.copyBuild('build-1')).toBe('new-build');
    await result.current.likeBuild('build-1');
    await result.current.unlikeBuild('build-1');
    await result.current.addComment('build-1', 'Comment', 'parent-1');
    expect(await result.current.getComments('build-1')).toEqual([]);
  });
  const writes = mockFetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
  expect(writes.map(body => body.action)).toEqual(['create', 'update', 'delete', 'copy', 'like', 'unlike', 'add_comment']);
  expect(writes[0].group_id).toBe('group-1');
  expect(writes[3].group_id).toBe('group-1');
  expect(writes[6].parent_id).toBe('parent-1');
  expect(supabase.from).not.toHaveBeenCalled();
});
