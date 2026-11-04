import { readStandalonePublicGroup, submitStandaloneRecruitmentApplication } from '../public-service';
import { MemberRequestError } from '../member-request';

const mockGroupFindUnique = jest.fn();
const mockGroupMemberCount = jest.fn();
const mockEventsCount = jest.fn();
const mockMembersCount = jest.fn();
const mockGroupGamesFindMany = jest.fn();
const mockApplicationCreate = jest.fn();
const mockQueryRaw = jest.fn();
const mockTransaction = jest.fn();
const transactionClient = {
  $queryRaw: (...args: unknown[]) => mockQueryRaw(...args),
  groups: { findUnique: (...args: unknown[]) => mockGroupFindUnique(...args) },
  group_games: { findMany: (...args: unknown[]) => mockGroupGamesFindMany(...args) },
  recruitment_applications: { create: (...args: unknown[]) => mockApplicationCreate(...args) },
};

jest.mock('@/server/data/prisma', () => ({
  getPrisma: () => ({
    groups: { findUnique: (...args: unknown[]) => mockGroupFindUnique(...args) },
    group_members: { count: (...args: unknown[]) => mockGroupMemberCount(...args) },
    events: { count: (...args: unknown[]) => mockEventsCount(...args) },
    members: { count: (...args: unknown[]) => mockMembersCount(...args) },
    group_games: { findMany: (...args: unknown[]) => mockGroupGamesFindMany(...args) },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  }),
}));

const groupId = 'c0a80101-0000-4000-8000-000000000001';
const validApplication = {
  group_id: groupId,
  game_slug: 'wowforever',
  discord_username: 'player-name',
  character_name: 'Hero',
  primary_class: 'Mage',
  experience: 'Experienced player',
  availability: 'Evenings',
  message: 'Hello',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockGroupFindUnique.mockResolvedValue({
    id: groupId, name: 'Group', slug: 'group', is_public: true,
    recruitment_open: true, recruitment_message: null, public_description: null,
  });
  mockGroupMemberCount.mockResolvedValue(4);
  mockEventsCount.mockResolvedValue(2);
  mockMembersCount.mockResolvedValue(9);
  mockGroupGamesFindMany.mockResolvedValue([{ game_slug: 'wowforever', archived: false }]);
  mockQueryRaw.mockResolvedValue([]);
  mockApplicationCreate.mockResolvedValue({});
  mockTransaction.mockImplementation(async (callback: (tx: typeof transactionClient) => unknown) => callback(transactionClient));
});

it('returns only public group fields with the summary counts and game rows', async () => {
  await expect(readStandalonePublicGroup('group')).resolves.toEqual({
    clan: expect.objectContaining({ id: groupId, name: 'Group' }),
    groupGames: [{ game_slug: 'wowforever', archived: false }],
    memberCount: 4,
    characterCount: 9,
    upcomingEvents: 2,
  });
  expect(mockGroupFindUnique).toHaveBeenCalledWith(expect.objectContaining({
    where: { slug: 'group' },
    select: expect.not.objectContaining({ group_webhook_url: true }),
  }));
  expect(mockGroupMemberCount).toHaveBeenCalledWith({
    where: { group_id: groupId, role: { in: ['admin', 'officer', 'member'] } },
  });
});

it('rejects missing and private groups from the public endpoint service', async () => {
  mockGroupFindUnique.mockResolvedValueOnce(null);
  await expect(readStandalonePublicGroup('unknown')).rejects.toMatchObject({ status: 404 });

  mockGroupFindUnique.mockResolvedValueOnce({ id: groupId, is_public: false });
  await expect(readStandalonePublicGroup('private')).rejects.toMatchObject({ status: 403 });
});

it('submits a validated application only while public recruitment is open for an enabled game', async () => {
  await expect(submitStandaloneRecruitmentApplication(validApplication)).resolves.toEqual({ success: true });
  expect(mockApplicationCreate).toHaveBeenCalledWith({
    data: {
      group_id: groupId,
      game_slug: 'wowforever',
      user_id: null,
      discord_username: 'player-name',
      character_name: 'Hero',
      primary_class: 'Mage',
      experience: 'Experienced player',
      availability: 'Evenings',
      message: 'Hello',
    },
  });
  expect(mockTransaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 10000 });

  mockGroupGamesFindMany.mockResolvedValueOnce([{ game_slug: 'wowforever', archived: true }]);
  await expect(submitStandaloneRecruitmentApplication(validApplication))
    .rejects.toMatchObject({ status: 409 });
  expect(mockApplicationCreate).toHaveBeenCalledTimes(1);
});

it('rejects invalid fields, closed recruitment, and non-public groups', async () => {
  await expect(submitStandaloneRecruitmentApplication({ ...validApplication, review_notes: 'forged' }))
    .rejects.toMatchObject({ status: 400 });
  await expect(submitStandaloneRecruitmentApplication({ ...validApplication, discord_username: '  ' }))
    .rejects.toMatchObject({ status: 400 });
  await expect(submitStandaloneRecruitmentApplication({ ...validApplication, game_slug: 'invalid' }))
    .rejects.toMatchObject({ status: 400 });

  mockGroupFindUnique.mockResolvedValueOnce({ id: groupId, is_public: true, recruitment_open: false });
  await expect(submitStandaloneRecruitmentApplication(validApplication))
    .rejects.toBeInstanceOf(MemberRequestError);

  mockGroupFindUnique.mockResolvedValueOnce({ id: groupId, is_public: false, recruitment_open: true });
  await expect(submitStandaloneRecruitmentApplication(validApplication))
    .rejects.toMatchObject({ status: 403 });
  expect(mockApplicationCreate).not.toHaveBeenCalled();
});
