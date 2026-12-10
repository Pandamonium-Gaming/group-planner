import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { readStandaloneActivity } from '../activity-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders activity summaries and inactivity alerts with stable tie-breakers', async () => {
  const findSummaries = jest.fn().mockResolvedValue([]);
  const findAlerts = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    member_activity_summary: { findMany: findSummaries },
    inactivity_alerts: { findMany: findAlerts },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'admin',
    permissions: [],
  });

  await readStandaloneActivity(userId, groupId);

  expect(findSummaries).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ total_activities_30d: 'desc' }, { user_id: 'asc' }],
  }));
  expect(findAlerts).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ days_inactive: 'desc' }, { id: 'asc' }],
  }));
});
