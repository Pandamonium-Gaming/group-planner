import { POST } from '../route';
import { legacyGroupIconUpload, standaloneGroupIconUpload } from '@/server/groups/icon-route';

jest.mock('next/server', () => ({ NextResponse: { json: jest.fn() } }));
jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/groups/icon-route', () => ({
  legacyGroupIconUpload: jest.fn(),
  standaloneGroupIconUpload: jest.fn(),
}));

const { getDataBackend } = jest.requireMock('@/server/data/backend') as { getDataBackend: jest.Mock };

beforeEach(() => jest.clearAllMocks());

it('dispatches uploads to the selected backend handler', async () => {
  const request = {} as Parameters<typeof POST>[0];
  getDataBackend.mockReturnValue('postgres');
  await POST(request);
  expect(standaloneGroupIconUpload).toHaveBeenCalledWith(request);
  expect(legacyGroupIconUpload).not.toHaveBeenCalled();

  jest.clearAllMocks();
  getDataBackend.mockReturnValue('supabase');
  await POST(request);
  expect(legacyGroupIconUpload).toHaveBeenCalledWith(request);
  expect(standaloneGroupIconUpload).not.toHaveBeenCalled();
});
