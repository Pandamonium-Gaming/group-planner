import {
  readStandalonePublicGroup,
  submitLegacyRecruitmentApplication,
  submitStandaloneRecruitmentApplication,
} from '../public-service';
import { MemberRequestError } from '../member-request';

const mockGroupFindUnique = jest.fn();
const mockGroupMemberCount = jest.fn();
const mockEventsCount = jest.fn();
const mockMembersCount = jest.fn();
const mockGroupGamesFindMany = jest.fn();
const mockApplicationCreate = jest.fn();
const mockQueryRaw = jest.fn();
const mockTransaction = jest.fn();
const mockSupabaseFrom = jest.fn();
const mockCreateClient = jest.fn();
const mockLegacyInsert = jest.fn();
let legacyGroupResult: unknown;
let legacyGamesResult: unknown;
let legacyInsertResult: unknown;
const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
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
jest.mock('@supabase/supabase-js', () => ({ createClient: (...args: unknown[]) => mockCreateClient(...args) }));

function legacyQuery(table: string) {
  const query: Record<string, unknown> = {};
  for (const method of ['select', 'eq']) query[method] = jest.fn(() => query);
  query.maybeSingle = jest.fn(async () => legacyGroupResult);
  query.insert = jest.fn((value: unknown) => {
    mockLegacyInsert(value);
    return query;
  });
  query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
    Promise.resolve(table === 'group_games' ? legacyGamesResult : legacyInsertResult).then(resolve, reject);
  return query;
}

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
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  legacyGroupResult = {
    data: { id: groupId, is_public: true, recruitment_open: true },
    error: null,
  };
  legacyGamesResult = {
    data: [{ game_slug: 'wowforever', archived: false }],
    error: null,
  };
  legacyInsertResult = { error: null };
  mockLegacyInsert.mockReset();
  mockSupabaseFrom.mockImplementation((table: string) => legacyQuery(table));
  mockCreateClient.mockReturnValue({ from: mockSupabaseFrom });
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

afterEach(() => {
  if (originalSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
  if (originalServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRoleKey;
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

it('submits validated legacy applications only for public groups, open recruitment, and enabled games', async () => {
  await expect(submitLegacyRecruitmentApplication(validApplication)).resolves.toEqual({ success: true });
  expect(mockCreateClient).toHaveBeenCalledWith('http://supabase.test', 'service-role');
  expect(mockSupabaseFrom).toHaveBeenCalledWith('recruitment_applications');
  expect(mockLegacyInsert).toHaveBeenCalledWith({
    group_id: groupId,
    game_slug: 'wowforever',
    user_id: null,
    discord_username: 'player-name',
    character_name: 'Hero',
    primary_class: 'Mage',
    experience: 'Experienced player',
    availability: 'Evenings',
    message: 'Hello',
  });

  legacyGamesResult = {
    data: [{ game_slug: 'wowforever', archived: true }],
    error: null,
  };
  await expect(submitLegacyRecruitmentApplication(validApplication)).rejects.toMatchObject({ status: 409 });

  legacyGroupResult = {
    data: { id: groupId, is_public: true, recruitment_open: false },
    error: null,
  };
  await expect(submitLegacyRecruitmentApplication(validApplication)).rejects.toMatchObject({ status: 409 });
});
