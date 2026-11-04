import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { supabase } from '@/lib/supabase';
import { updateClanIconUrl } from '@/lib/auth';
import { getClientAuthStack } from '@/lib/authStack';
import { GuildIconUploader } from './GuildIconUploader';

let mockAuthContext: { user: { id: string } | null; session: { access_token: string } | null };
jest.mock('@/components/auth/AuthProvider', () => ({
  useAuthContext: () => mockAuthContext,
}));
jest.mock('@/lib/authStack', () => ({ getClientAuthStack: jest.fn() }));
jest.mock('@/lib/supabase', () => ({ supabase: { storage: { from: jest.fn() } } }));
jest.mock('@/lib/auth', () => ({ updateClanIconUrl: jest.fn() }));

const mockFetch = jest.fn();
const originalFetch = global.fetch;
const originalCreateObjectUrl = URL.createObjectURL;
const originalRevokeObjectUrl = URL.revokeObjectURL;

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthContext = { user: { id: 'user-1' }, session: { access_token: 'session' } };
  global.fetch = mockFetch;
  URL.createObjectURL = jest.fn(() => 'blob:icon-preview');
  URL.revokeObjectURL = jest.fn();
});

afterEach(() => {
  global.fetch = originalFetch;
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

it('uploads through the standalone API in v2 without touching Supabase storage', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v2');
  mockAuthContext = { user: { id: 'user-1' }, session: null };
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, url: '/api/group/icons?group_id=group-1&v=version' }) });

  await uploadFile();

  expect(mockFetch).toHaveBeenCalledWith('/api/group/icon', expect.objectContaining({ method: 'POST' }));
  const form = mockFetch.mock.calls[0][1].body as FormData;
  expect(form.get('group_id')).toBe('group-1');
  expect(form.get('file')).toBeInstanceOf(File);
  expect(supabase.storage.from).not.toHaveBeenCalled();
  expect(updateClanIconUrl).not.toHaveBeenCalled();
});

it('still requires a Supabase session for legacy uploads', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  mockAuthContext = { user: { id: 'user-1' }, session: null };
  const { container } = render(<GuildIconUploader groupId="group-1" />);
  const input = container.querySelector('input[type="file"]');
  if (!input) throw new Error('File input was not rendered');
  fireEvent.change(input, {
    target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'icon.png', { type: 'image/png' })] },
  });
  expect(await screen.findByText('You must be logged in to upload a group icon.')).toBeInTheDocument();
  expect(supabase.storage.from).not.toHaveBeenCalled();
});

it('keeps the existing Supabase upload flow for v1', async () => {
  jest.mocked(getClientAuthStack).mockReturnValue('v1');
  const upload = jest.fn().mockResolvedValue({ error: null });
  const getPublicUrl = jest.fn().mockReturnValue({ data: { publicUrl: 'https://storage.example/icon.png' } });
  jest.mocked(supabase.storage.from).mockReturnValue({ upload, getPublicUrl } as never);
  jest.mocked(updateClanIconUrl).mockResolvedValue(undefined);

  await uploadFile();

  expect(supabase.storage.from).toHaveBeenCalledWith('aoc-guild-icons');
  expect(upload).toHaveBeenCalledWith('group-1/icon.png', expect.any(File), { upsert: true });
  expect(updateClanIconUrl).toHaveBeenCalledWith('group-1', 'https://storage.example/icon.png');
  await waitFor(() => expect(screen.getByText('Icon uploaded successfully!')).toBeInTheDocument());
});
