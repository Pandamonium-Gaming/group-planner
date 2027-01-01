import { getPrisma } from '@/server/data/prisma';
import { readStandaloneBuilds } from '../build-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const userId = '00000000-0000-4000-8000-000000000002';

it('orders standalone builds by likes and then ID', async () => {
  const findBuilds = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    builds: { findMany: findBuilds },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);

  await readStandaloneBuilds(null, null, null);

  expect(findBuilds).toHaveBeenCalledWith(expect.objectContaining({
    orderBy: [{ likes_count: 'desc' }, { id: 'asc' }],
    take: 100,
  }));
});

it('orders standalone comments by creation time and then ID', async () => {
  const findBuild = jest.fn().mockResolvedValue({ id: 'build-one', visibility: 'public', created_by: null });
  const findComments = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn((callback: (tx: unknown) => unknown) => callback({
    builds: { findUnique: findBuild },
    build_comments: { findMany: findComments },
  }));
  mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);

  await readStandaloneBuilds(userId, null, '00000000-0000-4000-8000-000000000003');

  expect(findComments).toHaveBeenCalledWith({
    where: { build_id: '00000000-0000-4000-8000-000000000003' },
    include: { users: { select: { display_name: true } } },
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
  });
});
