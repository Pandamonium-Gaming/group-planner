import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import { readStandaloneAlliances } from '../alliance-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders standalone alliance memberships by creation time and then ID', async () => {
  const findMemberships = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    alliance_members: { findMany: findMemberships },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'admin',
    permissions: [],
  });

  await readStandaloneAlliances(userId, groupId);

  expect(findMemberships).toHaveBeenCalledWith(expect.objectContaining({
    where: { group_id: groupId, status: { in: ['active', 'pending'] } },
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
  }));
});
