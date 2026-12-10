import { createStandaloneGroup } from '../group-service';
import { getPrisma } from '@/server/data/prisma';

jest.mock('@/server/data/prisma', () => ({ getPrisma: jest.fn() }));

const group = { id: 'group-id', slug: 'example', name: 'Example', group_icon_url: null };
const tx = {
  groups: { create: jest.fn() },
  group_members: { create: jest.fn() },
};

beforeEach(() => {
  jest.clearAllMocks();
  tx.groups.create.mockResolvedValue(group);
  tx.group_members.create.mockResolvedValue({});
  jest.mocked(getPrisma).mockReturnValue({
    $transaction: (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
  } as never);
});

it('creates the group and creator membership in the same transaction', async () => {
  await expect(createStandaloneGroup('user-id', 'example', 'Example')).resolves.toEqual(group);
  expect(tx.groups.create).toHaveBeenCalledWith({
    data: { slug: 'example', name: 'Example', created_by: 'user-id' },
    select: { id: true, slug: true, name: true, group_icon_url: true },
  });
  expect(tx.group_members.create).toHaveBeenCalledWith({
    data: {
      group_id: 'group-id',
      user_id: 'user-id',
      role: 'admin',
      is_creator: true,
      approved_at: expect.any(Date),
      approved_by: 'user-id',
    },
  });
});

it('propagates membership creation failures so the transaction can roll back', async () => {
  tx.group_members.create.mockRejectedValueOnce(new Error('Membership insert failed'));
  await expect(createStandaloneGroup('user-id', 'example', 'Example')).rejects.toThrow('Membership insert failed');
});
