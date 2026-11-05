const mockTransaction = jest.fn();
const mockFindMembers = jest.fn();
const mockFindShips = jest.fn();

jest.mock('@/server/data/prisma', () => ({
  getPrisma: () => ({ $transaction: mockTransaction }),
}));
jest.mock('@/server/permissions/group-permissions-service', () => ({
  getGroupPermissionsSnapshot: jest.fn().mockResolvedValue({
    groupId: 'group-one',
    userId: 'user-one',
    role: 'member',
    permissions: [],
  }),
}));

import { readStandaloneShips } from '../ship-service';
import { shipOverviewCharacterColumns, shipOverviewCharacterSelect } from '../ship-contract';

const transaction = {
  members: { findMany: mockFindMembers },
  character_ships: { findMany: mockFindShips },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockTransaction.mockImplementation((work: (tx: typeof transaction) => Promise<unknown>) => work(transaction));
  mockFindMembers.mockResolvedValue([{
    id: '11111111-1111-4111-8111-111111111111',
    group_id: '11111111-1111-4111-8111-111111111112',
    user_id: '11111111-1111-4111-8111-111111111113',
    discord_id: null,
    game_slug: 'starcitizen',
    name: 'Pilot',
    race: null,
    primary_archetype: null,
    secondary_archetype: null,
    level: 1,
    is_main: true,
    created_at: new Date('2026-01-01T00:00:00Z'),
  }]);
  mockFindShips.mockResolvedValue([]);
});

it('returns only the ship-overview character projection shared with Supabase', async () => {
  const result = await readStandaloneShips('11111111-1111-4111-8111-111111111113', '11111111-1111-4111-8111-111111111112');

  expect(mockFindMembers).toHaveBeenCalledWith({
    where: { group_id: '11111111-1111-4111-8111-111111111112', game_slug: 'starcitizen' },
    select: shipOverviewCharacterSelect,
    orderBy: [{ is_main: 'desc' }, { name: 'asc' }, { id: 'asc' }],
  });
  expect(result.characters).toHaveLength(1);
  expect(Object.keys(result.characters[0]).sort()).toEqual([...Object.keys(shipOverviewCharacterSelect), 'professions'].sort());
  expect(shipOverviewCharacterColumns.split(', ').sort()).toEqual(Object.keys(shipOverviewCharacterSelect).sort());
});
