import { renderHook, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { useAchievements } from '../useAchievements';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

const first = {
  id: 'group-achievement-a',
  group_id: 'group-one',
  achievement_id: 'achievement-a',
  current_value: 0,
  is_unlocked: false,
  created_at: '',
  updated_at: '',
  definition: { id: 'achievement-a' },
};
const second = {
  ...first,
  id: 'group-achievement-b',
  achievement_id: 'achievement-b',
  definition: { id: 'achievement-b' },
};

it('preserves the server-defined achievement ordering', async () => {
  jest.mocked(apiFetch).mockResolvedValue({
    ok: true,
    json: async () => ({ achievements: [second, first] }),
  } as Response);

  const { result } = renderHook(() => useAchievements('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.achievements.map(row => row.achievement_id)).toEqual([
    'achievement-b',
    'achievement-a',
  ]);
});
