import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getStandaloneGroupIcon, putStandaloneGroupIcon } from '../icon-service';

const mockGroupFindUnique = jest.fn();
const mockGroupUpdate = jest.fn();
const mockS3Send = jest.fn();
const mockPermissions = jest.fn();

jest.mock('@/server/data/prisma', () => ({
  getPrisma: () => ({
    groups: {
      findUnique: (...args: unknown[]) => mockGroupFindUnique(...args),
      update: (...args: unknown[]) => mockGroupUpdate(...args),
    },
  }),
}));

jest.mock('@/server/permissions/group-permissions-service', () => ({
  getGroupPermissionsSnapshot: (...args: unknown[]) => mockPermissions(...args),
}));

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({ send: mockS3Send })),
  DeleteObjectCommand: jest.fn().mockImplementation((input) => ({ input })),
  GetObjectCommand: jest.fn().mockImplementation((input) => ({ input })),
  PutObjectCommand: jest.fn().mockImplementation((input) => ({ input })),
}));

const groupId = 'c0a80101-0000-4000-8000-000000000001';
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const originalEnv = {
  endpoint: process.env.S3_ENDPOINT,
  key: process.env.S3_ACCESS_KEY,
  secret: process.env.S3_SECRET_KEY,
  bucket: process.env.S3_BUCKET,
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.S3_ENDPOINT = 'http://object-store:9000';
  process.env.S3_ACCESS_KEY = 'app-key';
  process.env.S3_SECRET_KEY = 'app-secret';
  process.env.S3_BUCKET = 'group-icons';
  mockPermissions.mockResolvedValue({ permissions: ['settings_edit'] });
  mockGroupFindUnique.mockResolvedValue({ group_icon_url: 'https://old-storage.example/icon.png' });
  mockGroupUpdate.mockResolvedValue({});
});

afterAll(() => {
  if (originalEnv.endpoint === undefined) delete process.env.S3_ENDPOINT;
  else process.env.S3_ENDPOINT = originalEnv.endpoint;
  if (originalEnv.key === undefined) delete process.env.S3_ACCESS_KEY;
  else process.env.S3_ACCESS_KEY = originalEnv.key;
  if (originalEnv.secret === undefined) delete process.env.S3_SECRET_KEY;
  else process.env.S3_SECRET_KEY = originalEnv.secret;
  if (originalEnv.bucket === undefined) delete process.env.S3_BUCKET;
  else process.env.S3_BUCKET = originalEnv.bucket;
});

it('requires effective settings permission and validates the image signature', async () => {
  mockPermissions.mockResolvedValueOnce({ permissions: ['events_read'] });
  await expect(putStandaloneGroupIcon('user-1', groupId, png, 'image/png'))
    .rejects.toMatchObject({ status: 403 });
  expect(mockS3Send).not.toHaveBeenCalled();
  expect(mockPermissions).toHaveBeenCalledWith(groupId, ['user-1']);

  await expect(putStandaloneGroupIcon('user-1', groupId, Buffer.from('not an image'), 'image/png'))
    .rejects.toMatchObject({ status: 400 });
  expect(mockS3Send).not.toHaveBeenCalled();
});

it('writes the private object and saves a cache-busted public app URL', async () => {
  mockS3Send.mockResolvedValue({});
  const result = await putStandaloneGroupIcon('user-1', groupId, png, 'image/png');

  expect(S3Client).toHaveBeenCalledWith(expect.objectContaining({
    endpoint: 'http://object-store:9000',
    forcePathStyle: true,
    credentials: { accessKeyId: 'app-key', secretAccessKey: 'app-secret' },
  }));
  expect(PutObjectCommand).toHaveBeenCalledWith({
    Bucket: 'group-icons',
    Key: expect.stringMatching(new RegExp(`^${groupId}/icon/[0-9a-f-]{36}$`)),
    Body: png,
    ContentType: 'image/png',
  });
  expect(mockGroupUpdate).toHaveBeenCalledWith({
    where: { id: groupId },
    data: { group_icon_url: expect.stringMatching(new RegExp(`^/api/group/icons\\?group_id=${groupId}&v=`)) },
  });
  expect(result).toEqual({ success: true, url: mockGroupUpdate.mock.calls[0][0].data.group_icon_url });
});

it('retains the previous icon after replacing it', async () => {
  mockGroupFindUnique.mockResolvedValueOnce({ id: groupId, group_icon_url:
    `/api/group/icons?group_id=${groupId}&v=11111111-1111-4111-8111-111111111111` });
  mockS3Send.mockResolvedValue({});

  await putStandaloneGroupIcon('user-1', groupId, png, 'image/png');
  expect(DeleteObjectCommand).not.toHaveBeenCalled();
  expect(mockS3Send).toHaveBeenCalledTimes(1);
});

it('retains an uploaded object when the database update outcome is uncertain', async () => {
  const failure = new Error('Database unavailable');
  mockS3Send.mockResolvedValue({});
  mockGroupUpdate.mockRejectedValue(failure);

  await expect(putStandaloneGroupIcon('user-1', groupId, png, 'image/png')).rejects.toBe(failure);
  expect(DeleteObjectCommand).not.toHaveBeenCalled();
  expect(mockS3Send).toHaveBeenCalledTimes(1);
});

it('serves only icons recorded as standalone URLs', async () => {
  mockGroupFindUnique.mockResolvedValueOnce({ group_icon_url: 'https://old-storage.example/icon.png' });
  await expect(getStandaloneGroupIcon(groupId, '11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ status: 404 });
  expect(mockS3Send).not.toHaveBeenCalled();

  mockGroupFindUnique.mockResolvedValueOnce({
    group_icon_url: `/api/group/icons?group_id=${groupId}&v=11111111-1111-4111-8111-111111111111`,
  });
  mockS3Send.mockResolvedValue({
    Body: { transformToByteArray: async () => new Uint8Array(png) },
    ContentType: 'image/png',
  });
  await expect(getStandaloneGroupIcon(groupId, '11111111-1111-4111-8111-111111111111')).resolves.toEqual({
    body: png,
    contentType: 'image/png',
  });
  expect(GetObjectCommand).toHaveBeenCalledWith({
    Bucket: 'group-icons',
    Key: `${groupId}/icon/11111111-1111-4111-8111-111111111111`,
  });
  expect(DeleteObjectCommand).not.toHaveBeenCalled();
});
