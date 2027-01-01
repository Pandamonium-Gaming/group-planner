import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { apiFetch } from '@/lib/apiFetch';
import { GuildIconUploader } from './GuildIconUploader';

let mockAuthContext: { user: { id: string } | null; session: { access_token: string } | null };
jest.mock('@/components/auth/AuthProvider', () => ({
  useAuthContext: () => mockAuthContext,
}));
jest.mock('@/lib/apiFetch', () => ({ apiFetch: jest.fn() }));

const originalCreateObjectUrl = URL.createObjectURL;
const originalRevokeObjectUrl = URL.revokeObjectURL;

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthContext = { user: { id: 'user-1' }, session: { access_token: 'session' } };
  URL.createObjectURL = jest.fn(() => 'blob:icon-preview');
  URL.revokeObjectURL = jest.fn();
});

afterEach(() => {
  URL.createObjectURL = originalCreateObjectUrl;
  URL.revokeObjectURL = originalRevokeObjectUrl;
});

async function uploadFile() {
  const { container } = render(<GuildIconUploader groupId="group-1" onUploaded={jest.fn()} />);
  const input = container.querySelector('input[type="file"]');
  if (!input) throw new Error('File input was not rendered');
  fireEvent.change(input, {
    target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'icon.png', { type: 'image/png' })] },
  });
  await screen.findByText('Icon uploaded successfully!');
}

it('uploads through the app API without requiring a Supabase session', async () => {
  mockAuthContext = { user: { id: 'user-1' }, session: null };
  jest.mocked(apiFetch).mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, url: 'https://storage.example/icon.png' }),
  } as Response);

  await uploadFile();

  expect(apiFetch).toHaveBeenCalledWith('/api/group/icon', expect.objectContaining({ method: 'POST' }));
  const form = jest.mocked(apiFetch).mock.calls[0][1]?.body as FormData;
  expect(form.get('group_id')).toBe('group-1');
  expect(form.get('file')).toBeInstanceOf(File);
});

it('requires a signed-in user before submitting an upload', async () => {
  mockAuthContext = { user: { id: 'user-1' }, session: null };
  mockAuthContext.user = null;
  const { container } = render(<GuildIconUploader groupId="group-1" />);
  const input = container.querySelector('input[type="file"]');
  if (!input) throw new Error('File input was not rendered');
  fireEvent.change(input, {
    target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'icon.png', { type: 'image/png' })] },
  });
  expect(await screen.findByText('You must be logged in to upload a group icon.')).toBeInTheDocument();
  expect(apiFetch).not.toHaveBeenCalled();
});
