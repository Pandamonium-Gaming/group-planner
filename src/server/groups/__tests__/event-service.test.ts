import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { readStandaloneEvents } from '../event-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders standalone events and announcements with stable ID tie-breakers', async () => {
  const findEvents = jest.fn().mockResolvedValue([]);
  const findAnnouncements = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    events: { findMany: findEvents },
    announcements: { findMany: findAnnouncements },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'admin',
    permissions: ['events_read'],
  });

  await readStandaloneEvents(userId, groupId, 'wowforever');

  expect(findEvents).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ starts_at: 'asc' }, { id: 'asc' }],
  }));
  expect(findAnnouncements).toHaveBeenCalledWith({
    where: { group_id: groupId },
    orderBy: [{ is_pinned: 'desc' }, { created_at: 'desc' }, { id: 'asc' }],
    take: 20,
  });
});
