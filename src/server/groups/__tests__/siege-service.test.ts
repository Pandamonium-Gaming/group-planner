import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { readStandaloneSieges } from '../siege-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders siege events by start time and then ID', async () => {
  const findSieges = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    siege_events: { findMany: findSieges },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'member',
    permissions: ['siege_view_rosters'],
  });

  await readStandaloneSieges(userId, groupId);

  expect(findSieges).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ starts_at: 'asc' }, { id: 'asc' }],
  }));
});
