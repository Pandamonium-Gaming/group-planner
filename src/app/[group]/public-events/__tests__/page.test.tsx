import React from 'react';
import { render, screen } from '@testing-library/react';
import PublicGroupEventsPage, { generateMetadata } from '../page';

(globalThis as unknown as { React: typeof React }).React = React;

const mockGroupFindUnique = jest.fn();
const mockSingle = jest.fn();
const mockEq = jest.fn(() => ({ maybeSingle: mockSingle }));
const mockSelect = jest.fn(() => ({ eq: mockEq }));
const mockFrom = jest.fn(() => ({ select: mockSelect }));

jest.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  },
}));
jest.mock('@/server/data/prisma', () => ({
  getPrisma: () => ({ groups: { findUnique: mockGroupFindUnique } }),
}));
jest.mock('@/lib/supabase', () => ({
  supabase: { from: mockFrom },
}));
jest.mock('@/components/views/PublicEventsPageWrapper', () => ({
  PublicEventsPageWrapper: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('@/components/views/PublicClanEventsView', () => ({
  PublicClanEventsView: (props: { groupId: string; groupName: string; groupSlug: string }) => (
    <div data-testid="public-events" data-group-id={props.groupId} data-group-name={props.groupName} data-group-slug={props.groupSlug} />
  ),
}));

const params = Promise.resolve({ group: 'guild' });
const group = { id: 'group-id', name: 'Guild', slug: 'guild' };
const originalDataBackend = process.env.APP_DATA_BACKEND;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  mockGroupFindUnique.mockResolvedValue(group);
  mockSingle.mockResolvedValue({ data: group, error: null });
});

afterEach(() => {
  if (originalDataBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalDataBackend;
});

it('uses a minimal PostgreSQL group projection for metadata and page rendering', async () => {
  await expect(generateMetadata({ params })).resolves.toEqual({ title: 'Guild - Public Events' });
  const page = await PublicGroupEventsPage({ params });
  render(page);

  expect(screen.getByTestId('public-events')).toHaveAttribute('data-group-id', 'group-id');
  expect(mockGroupFindUnique).toHaveBeenCalledWith({
    where: { slug: 'guild' },
    select: { id: true, name: true, slug: true },
  });
  expect(mockFrom).not.toHaveBeenCalled();
});

it('preserves the Supabase lookup for v1 and redirects when a group is missing', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  mockGroupFindUnique.mockResolvedValue(null);
  mockSingle.mockResolvedValue({ data: null, error: null });

  await expect(generateMetadata({ params })).resolves.toEqual({ title: 'Public Events' });
  await expect(PublicGroupEventsPage({ params })).rejects.toThrow('NEXT_REDIRECT:/');
  expect(mockFrom).toHaveBeenCalledWith('groups');
  expect(mockGroupFindUnique).not.toHaveBeenCalled();
});

it('redirects for a missing standalone group without querying Supabase', async () => {
  mockGroupFindUnique.mockResolvedValue(null);
  await expect(PublicGroupEventsPage({ params })).rejects.toThrow('NEXT_REDIRECT:/');
  expect(mockFrom).not.toHaveBeenCalled();
});

it('reports legacy lookup failures instead of treating them as missing groups', async () => {
  process.env.APP_DATA_BACKEND = 'supabase';
  mockSingle.mockResolvedValue({ data: null, error: { message: 'Database unavailable' } });
  await expect(generateMetadata({ params })).rejects.toThrow('Failed to load public events group: Database unavailable');
  await expect(PublicGroupEventsPage({ params })).rejects.toThrow('Failed to load public events group: Database unavailable');
});
