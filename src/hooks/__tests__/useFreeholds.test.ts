import { act, renderHook, waitFor } from '@testing-library/react';
import { useFreeholds } from '../useFreeholds';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));

const freehold = {
  id: '22222222-2222-4222-8222-222222222222',
  group_id: '11111111-1111-4111-8111-111111111111',
  owner_id: 'signed-user',
  name: 'Crimson Hold',
  buildings: [{ id: 'building-1', building_type: 'tavern' }],
  owner: { display_name: 'Player One' },
  owner_character: { name: 'Lord Crimson' },
};

it('loads API freeholds with owner, character, and building details', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ freeholds: [freehold], myFreeholdId: freehold.id }),
  });
  const { result } = renderHook(() => useFreeholds(freehold.group_id));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.freeholds).toEqual([freehold]);
  expect(result.current.myFreehold?.id).toBe(freehold.id);
  expect(result.current.freeholds[0].buildings).toHaveLength(1);
});

it('reports API and invalid response errors instead of fabricating empty data', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 403,
    json: async () => ({ error: 'Forbidden' }),
  });
  const { result } = renderHook(() => useFreeholds(freehold.group_id));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBe('Forbidden');

  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ freeholds: 'invalid', myFreeholdId: null }),
  });
  await act(async () => result.current.refresh());
  expect(result.current.error).toBe('Invalid freehold response');
});
