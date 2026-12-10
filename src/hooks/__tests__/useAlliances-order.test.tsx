import { renderHook, waitFor } from '@testing-library/react';
import { useAlliances } from '../useAlliances';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/auth', () => ({ getSession: jest.fn().mockResolvedValue({ access_token: 'access-token' }) }));

const firstAlliance = { id: 'alliance-first', members: [] };
const secondAlliance = { id: 'alliance-second', members: [] };

it('uses the authenticated API for v1 and preserves the alliance order returned by the server', async () => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ alliances: [firstAlliance, secondAlliance] }),
  });
  global.fetch = fetchMock;

  const { result } = renderHook(() => useAlliances('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(result.current.alliances.map(alliance => alliance.id)).toEqual([
    firstAlliance.id,
    secondAlliance.id,
  ]);
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/group/alliances?group_id=group-one',
    expect.objectContaining({ credentials: 'include' }),
  );
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer access-token');
});
