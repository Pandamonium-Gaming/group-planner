import { renderHook, waitFor } from '@testing-library/react';
import { useFreeholds } from '../useFreeholds';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/auth', () => ({ getSession: jest.fn().mockResolvedValue({ access_token: 'access-token' }) }));

it('uses the authenticated API for v1 freehold reads', async () => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ freeholds: [], myFreeholdId: null }),
  });
  global.fetch = fetchMock;

  const { result } = renderHook(() => useFreeholds('group-one'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/group/freeholds?group_id=group-one',
    expect.objectContaining({ credentials: 'include' }),
  );
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer access-token');
});
