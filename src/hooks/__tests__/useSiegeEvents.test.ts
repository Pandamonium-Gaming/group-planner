import { renderHook, waitFor } from '@testing-library/react';
import { useSiegeEvents } from '../useSiegeEvents';

jest.mock('@/lib/authStack', () => ({ getClientAuthStack: () => 'v1' }));
jest.mock('@/lib/auth', () => ({ getSession: jest.fn().mockResolvedValue({ access_token: 'access-token' }) }));

const groupId = '11111111-1111-4111-8111-111111111111';
const siege = {
  id: '22222222-2222-4222-8222-222222222222',
  group_id: groupId,
  title: 'Castle Siege',
  siege_type: 'castle_attack',
  target_name: 'Red Castle',
  starts_at: '2099-06-15T18:00:00.000Z',
  max_participants: 250,
  frontline_needed: 80,
  ranged_needed: 60,
  healer_needed: 40,
  siege_operator_needed: 20,
  scout_needed: 10,
  reserve_needed: 40,
  is_cancelled: false,
  siege_roster: [{
    id: '33333333-3333-4333-8333-333333333333',
    siege_id: '22222222-2222-4222-8222-222222222222',
    character_id: '44444444-4444-4444-8444-444444444444',
    role: 'frontline',
    is_leader: false,
    priority: 1,
    status: 'confirmed',
    signed_up_at: '2026-11-03T11:00:00.000Z',
    members: {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Tank',
      race: 'tulnar',
      primary_archetype: 'tank',
      secondary_archetype: 'fighter',
      level: 50,
      is_main: true,
    },
  }],
};

it('loads API siege data, enriches roster characters and sends v1 bearer authentication', async () => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ sieges: [siege] }),
  });
  global.fetch = fetchMock;

  const { result } = renderHook(() => useSiegeEvents(groupId));
  await waitFor(() => expect(result.current.sieges).toHaveLength(1));

  expect(result.current.sieges[0].roster[0].character?.name).toBe('Tank');
  expect(result.current.upcomingSieges.map(event => event.id)).toEqual([siege.id]);
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/group/sieges?group_id=${groupId}`,
    expect.objectContaining({ credentials: 'include' }),
  );
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer access-token');
});

it('surfaces API errors through the hook error state', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: false,
    status: 403,
    json: async () => ({ error: 'Forbidden' }),
  });

  const { result } = renderHook(() => useSiegeEvents(groupId));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toBe('Forbidden');
  expect(result.current.sieges).toEqual([]);
});
