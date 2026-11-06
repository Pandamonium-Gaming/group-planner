import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { readStandaloneLoot } from '../loot-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders standalone loot leaderboard and history deterministically', async () => {
  const findSystem = jest.fn().mockResolvedValue({
    id: 'loot-system-one',
    group_id: groupId,
    system_type: 'dkp',
    decay_rate: 0,
  });
  const findPoints = jest.fn().mockResolvedValue([]);
  const findHistory = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    loot_systems: { findFirst: findSystem },
    dkp_points: { findMany: findPoints },
    loot_history: { findMany: findHistory },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'admin',
    permissions: [],
  });

  await readStandaloneLoot(userId, groupId);

  expect(findPoints).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ current_points: 'desc' }, { character_id: 'asc' }],
  }));
  expect(findHistory).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ dropped_at: 'desc' }, { id: 'asc' }],
    take: 50,
  }));
});
