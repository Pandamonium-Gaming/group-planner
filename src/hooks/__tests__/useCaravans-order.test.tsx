import { renderHook, waitFor } from '@testing-library/react';
import { useCaravans } from '../useCaravans';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/auth', () => ({ getSession: jest.fn().mockResolvedValue({ access_token: 'access-token' }) }));

it('uses the authenticated API for v1 caravan reads and preserves server ordering', async () => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ caravans: [{ id: 'caravan-a', escorts: [], waypoints: [] }, { id: 'caravan-b', escorts: [], waypoints: [] }] }),
  });
  global.fetch = fetchMock;

  const { result } = renderHook(() => useCaravans('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.caravans.map(caravan => caravan.id)).toEqual(['caravan-a', 'caravan-b']);
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/group/caravans?group_id=group-one',
    expect.objectContaining({ credentials: 'include' }),
  );
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer access-token');
});
