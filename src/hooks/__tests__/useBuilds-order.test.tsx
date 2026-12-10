import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { useBuilds } from '../useBuilds';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v2' }));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: (...args: Parameters<typeof fetch>) => global.fetch(...args) }));
jest.mock('@/lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const mockSupabase = jest.mocked(supabase);

it('loads builds and comments through the API', async () => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ builds: [], comments: [], current_user_id: null }),
  });
  global.fetch = fetchMock;

  const { result } = renderHook(() => useBuilds(null));
  await waitFor(() => expect(result.current.loading).toBe(false));
  await result.current.getComments('build-one');

  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/group/builds', expect.anything());
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/group/builds?comments_for=build-one', expect.anything());
  expect(mockSupabase.from).not.toHaveBeenCalled();
});
