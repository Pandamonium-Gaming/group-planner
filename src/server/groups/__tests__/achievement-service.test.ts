import { getPrisma } from '@/server/data/prisma';
import { readStandaloneAchievements } from '../achievement-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

it('orders achievement definitions and group progress with stable tie-breakers', async () => {
  const findDefinitions = jest.fn().mockResolvedValue([]);
  const findGroupAchievements = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    group_members: { findUnique: jest.fn().mockResolvedValue({ role: 'admin' }) },
    achievement_definitions: { findMany: findDefinitions },
    group_achievements: { findMany: findGroupAchievements },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);

  await readStandaloneAchievements(userId, groupId);

  expect(findDefinitions).toHaveBeenCalledWith({
    orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
  });
  expect(findGroupAchievements).toHaveBeenCalledWith({
    where: { group_id: groupId },
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
  });
});
