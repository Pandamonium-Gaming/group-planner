import { GET } from '../route';
import { readStandalonePublicGroup } from '@/server/groups/public-service';
import { MemberRequestError } from '@/server/groups/member-request';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('@/server/groups/public-service', () => ({ readStandalonePublicGroup: jest.fn() }));

const mockRead = jest.mocked(readStandalonePublicGroup);
const originalBackend = process.env.APP_DATA_BACKEND;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  jest.restoreAllMocks();
});

it('serves standalone public group data without Supabase credentials', async () => {
  mockRead.mockResolvedValue({
    clan: {
      id: 'group-1', name: 'Group', slug: 'group', is_public: true,
      recruitment_open: true, recruitment_message: null, public_description: null,
    }, groupGames: [], memberCount: 0, characterCount: 0, upcomingEvents: 0,
  });
  const response = await GET({ url: 'http://localhost/api/clan-public?slug=group' } as never);
  expect(response.status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('group');
});

it('preserves public group errors and does not fabricate game lists', async () => {
  mockRead.mockRejectedValue(new Error('database offline'));
  expect((await GET({ url: 'http://localhost/api/clan-public?slug=group' } as never)).status).toBe(500);
  mockRead.mockRejectedValueOnce(new MemberRequestError(403, 'Group is not public'));
  expect((await GET({ url: 'http://localhost/api/clan-public?slug=group' } as never)).status).toBe(403);
  expect(mockRead).toHaveBeenCalledTimes(2);
});
