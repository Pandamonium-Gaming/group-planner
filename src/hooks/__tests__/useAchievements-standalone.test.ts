import { act, renderHook, waitFor } from '@testing-library/react';
import { useAchievements } from '../useAchievements';
import { supabase } from '@/lib/supabase';
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn(), auth: { getUser: jest.fn() } } }));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
const originalFetch = global.fetch;
const mockFetch = jest.fn();
const achievement = {
  id: 'group-achievement', group_id: 'group-one', achievement_id: 'achievement-one',
  current_value: 2, is_unlocked: false, created_at: '', updated_at: '',
  definition: { id: 'achievement-one', name: 'Local achievement', description: 'Test',
    category: 'guild', requirement_type: 'member_count', requirement_value: 3,
    is_hidden: false, points: 10, sort_order: 0, created_at: '' },
};
beforeEach(() => {
  jest.clearAllMocks();
  mockFetch.mockReset();
  global.fetch = mockFetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });
it('loads merged achievements from the signed API without initializing or querying Supabase', async () => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ achievements: [achievement] }) });
  const { result } = renderHook(() => useAchievements('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.achievements).toEqual([achievement]);
  expect(result.current.definitions).toEqual([achievement.definition]);
  expect(result.current.totalPoints).toBe(0);
  expect(mockFetch).toHaveBeenCalledWith('/api/group/achievements/sync?group_id=group-one', expect.objectContaining({
    method: 'GET', credentials: 'include', cache: 'no-store',
  }));
  expect(supabase.from).not.toHaveBeenCalled();
});
it('clears stale achievement data after errors and writes progress through the signed API', async () => {
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ achievements: [achievement] }) })
    .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ achievements: [achievement] }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ achievements: [achievement] }) });
  const { result } = renderHook(() => useAchievements('group-one'));
  await waitFor(() => expect(result.current.achievements).toHaveLength(1));
  await act(async () => { await result.current.refresh(); });
  expect(result.current.error).toBe('Forbidden');
  expect(result.current.achievements).toEqual([]);
  await act(async () => { await result.current.refresh(); });
  await act(async () => { await result.current.updateProgress('achievement-one', 4); });
  expect(JSON.parse(mockFetch.mock.calls[3][1].body)).toEqual({
    action: 'update_progress', group_id: 'group-one', achievement_id: 'achievement-one', value: 4,
  });
  expect(supabase.from).not.toHaveBeenCalled();
  expect(supabase.auth.getUser).not.toHaveBeenCalled();
});
