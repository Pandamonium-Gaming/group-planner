import { act, renderHook, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { useAchievements } from '../useAchievements';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

const mockApiFetch = jest.mocked(apiFetch);
const definition = {
  id: 'achievement-one',
  name: 'First Steps',
  description: 'Complete a first task',
  category: 'guild' as const,
  points: 10,
  requirement_type: 'member_count',
  requirement_value: 1,
  is_hidden: false,
  sort_order: 1,
  created_at: '',
};
const achievement = {
  id: 'group-achievement',
  group_id: 'group-one',
  achievement_id: definition.id,
  current_value: 1,
  is_unlocked: true,
  created_at: '',
  updated_at: '',
  definition,
};

function response(payload: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: jest.fn().mockResolvedValue(payload),
  } as unknown as Response;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockApiFetch.mockResolvedValue(response({ achievements: [achievement] }));
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('loads the merged achievement snapshot through the shared API client', async () => {
  const { result } = renderHook(() => useAchievements('group/one'));

  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.achievements).toEqual([achievement]);
  expect(result.current.definitions).toEqual([definition]);
  expect(result.current.unlockedCount).toBe(1);
  expect(result.current.totalPoints).toBe(10);
  expect(mockApiFetch).toHaveBeenCalledWith(
    '/api/group/achievements/sync?group_id=group%2Fone',
    expect.objectContaining({ credentials: 'include', cache: 'no-store' })
  );
});

it('clears stale data and exposes API errors after a failed refresh', async () => {
  const { result } = renderHook(() => useAchievements('group-one'));
  await waitFor(() => expect(result.current.achievements).toHaveLength(1));
  mockApiFetch.mockResolvedValueOnce(response({ error: 'Forbidden' }, false, 403));

  await act(async () => result.current.refresh());

  expect(result.current.achievements).toEqual([]);
  expect(result.current.definitions).toEqual([]);
  expect(result.current.error).toBe('Forbidden');
});

it('updates progress through the API and refreshes the snapshot', async () => {
  mockApiFetch
    .mockResolvedValueOnce(response({ achievements: [achievement] }))
    .mockResolvedValueOnce(response({ success: true }))
    .mockResolvedValueOnce(response({ achievements: [achievement] }));
  const { result } = renderHook(() => useAchievements('group-one'));
  await waitFor(() => expect(result.current.definitions).toHaveLength(1));

  await act(async () => result.current.updateProgress(definition.id, 4));

  expect(mockApiFetch).toHaveBeenNthCalledWith(
    2,
    '/api/group/achievements/sync',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        action: 'update_progress',
        group_id: 'group-one',
        achievement_id: definition.id,
        value: 4,
      }),
    })
  );
  expect(mockApiFetch).toHaveBeenCalledTimes(3);
});

it('rejects invalid snapshots and skips requests without a group', async () => {
  mockApiFetch.mockResolvedValueOnce(response({ achievements: [{ achievement_id: 'incomplete' }] }));
  const { result, rerender } = renderHook(({ groupId }) => useAchievements(groupId), {
    initialProps: { groupId: 'group-one' as string | null },
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.achievements).toEqual([]);
  expect(result.current.error).toBe('Invalid achievement response');

  mockApiFetch.mockClear();
  rerender({ groupId: null });
  expect(mockApiFetch).not.toHaveBeenCalled();
});
