import { renderHook, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { useParties } from '../useParties';

jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

const mockApiFetch = jest.mocked(apiFetch);

beforeEach(() => {
  mockApiFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ parties: [] }),
  } as Response);
});

it('loads parties through the shared authenticated endpoint for legacy auth', async () => {
  const { result } = renderHook(() => useParties('group-one', []));
  await waitFor(() => expect(result.current.loading).toBe(false));

  expect(mockApiFetch).toHaveBeenCalledWith(
    '/api/group/parties?group_id=group-one',
    expect.objectContaining({ credentials: 'include', cache: 'no-store' }),
  );
});
