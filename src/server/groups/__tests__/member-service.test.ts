import { getPrisma } from '@/server/data/prisma';
import { readStandaloneMembers } from '../member-service';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));

const mockGetPrisma = jest.mocked(getPrisma);
const groupId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

describe('readStandaloneMembers ordering', () => {
  const findUnique = jest.fn();
  const findMemberships = jest.fn();
  const findCharacters = jest.fn();
  const transaction = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    findUnique.mockResolvedValue({ role: 'member' });
    findMemberships.mockResolvedValue([]);
    findCharacters.mockResolvedValue([]);
    transaction.mockImplementation((callback: (tx: unknown) => unknown) => callback({
      group_members: { findUnique, findMany: findMemberships },
      members: { findMany: findCharacters },
    }));
    mockGetPrisma.mockReturnValue({ $transaction: transaction } as never);
  });

  it('orders membership rosters by role and then ID', async () => {
    await readStandaloneMembers(userId, { groupId, view: 'memberships' });

    expect(findMemberships).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ role: 'asc' }, { id: 'asc' }],
    }));
  });

  it('orders character rosters by main status, name and then ID', async () => {
    await readStandaloneMembers(userId, { groupId, view: 'characters' });

    expect(findCharacters).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ is_main: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    }));
  });
});
