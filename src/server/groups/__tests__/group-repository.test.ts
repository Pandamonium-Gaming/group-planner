const mockFindMany = jest.fn();

jest.mock('@/server/data/prisma', () => ({
  getPrisma: () => ({ groups: { findMany: mockFindMany } }),
}));

import { searchStandalonePublicGroups } from '../group-repository';

it('searches only public groups with a bounded explicit projection', async () => {
  const groups = [{ id: 'group-id', name: 'Example Guild', slug: 'example' }];
  mockFindMany.mockResolvedValue(groups);

  await expect(searchStandalonePublicGroups('example')).resolves.toBe(groups);
  expect(mockFindMany).toHaveBeenCalledWith({
    where: { is_public: true, name: { contains: 'example', mode: 'insensitive' } },
    select: { id: true, name: true, slug: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: 10,
  });
});
