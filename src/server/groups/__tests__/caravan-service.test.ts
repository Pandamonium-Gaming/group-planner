import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { readStandaloneCaravans } from '../caravan-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders caravans and their waypoints deterministically', async () => {
  const findCaravans = jest.fn().mockResolvedValue([{
    id: 'caravan-a',
    departure_at: new Date('2026-11-05T18:00:00.000Z'),
    caravan_escorts: [],
    caravan_waypoints: [
      { id: 'waypoint-b', order_index: 1 },
      { id: 'waypoint-a', order_index: 1 },
    ],
  }]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    caravan_events: { findMany: findCaravans },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'member',
    permissions: [],
  });

  const result = await readStandaloneCaravans(userId, groupId);

  expect(findCaravans).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ departure_at: 'asc' }, { id: 'asc' }],
  }));
  expect(result.caravans[0].waypoints.map(waypoint => waypoint.id)).toEqual(['waypoint-a', 'waypoint-b']);
});
