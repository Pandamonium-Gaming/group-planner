import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { readStandaloneGuildBank } from '../guild-bank-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));
jest.mock('@/server/permissions/group-permissions-service', () => ({ getGroupPermissionsSnapshot: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const mockPermissions = jest.mocked(getGroupPermissionsSnapshot);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders standalone guild-bank reads with stable ID tie-breakers', async () => {
  const findCatalog = jest.fn().mockResolvedValue([]);
  const findBank = jest.fn().mockResolvedValue({
    id: 'bank-one',
    group_id: groupId,
    name: 'Guild Bank',
    gold_balance: 0,
  });
  const findInventory = jest.fn().mockResolvedValue([]);
  const findTransactions = jest.fn().mockResolvedValue([]);
  const findRequests = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    resource_catalog: { findMany: findCatalog },
    guild_banks: { findUnique: findBank },
    bank_inventory: { findMany: findInventory },
    bank_transactions: { findMany: findTransactions },
    resource_requests: { findMany: findRequests },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  mockPermissions.mockResolvedValue({
    groupId,
    userId,
    role: 'admin',
    permissions: ['guild_bank_view_history'],
  });

  await readStandaloneGuildBank(userId, groupId);

  expect(findCatalog).toHaveBeenCalledWith({
    orderBy: [{ category: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  });
  expect(findInventory).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ last_updated_at: 'desc' }, { id: 'asc' }],
  }));
  expect(findTransactions).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
  }));
  expect(findRequests).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
  }));
});
