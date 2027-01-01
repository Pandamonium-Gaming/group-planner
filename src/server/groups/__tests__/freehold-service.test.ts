import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { readStandaloneFreeholds } from '../freehold-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders standalone freeholds by name and then ID', async () => {
  const findFreeholds = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    freeholds: { findMany: findFreeholds },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'admin',
    permissions: [],
  });

  await readStandaloneFreeholds(userId, groupId);

  expect(findFreeholds).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  }));
});
