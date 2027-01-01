/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from '../route';
import { getDataBackend } from '@/server/data/backend';
import { createClient } from '@supabase/supabase-js';
import { PUBLIC_EVENT_RSVP_SELECT, EVENT_GUEST_RSVP_SELECT } from '@/lib/events';

jest.mock('@/server/data/backend', () => ({ getDataBackend: jest.fn() }));
jest.mock('@/server/groups/event-route', () => ({ standaloneEventRequest: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));

const originalEnvironment = { ...process.env };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getDataBackend).mockReturnValue('supabase');
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
});

afterEach(() => {
  process.env = { ...originalEnvironment };
});

it('omits private RSVP notes and guest emails from public event results', async () => {
  const query: { eq: jest.Mock; order: jest.Mock } = { eq: jest.fn(), order: jest.fn() };
  query.order.mockReturnValueOnce(query).mockResolvedValueOnce({ data: [], error: null });
  query.eq.mockImplementation(() => query);
  const select = jest.fn().mockReturnValue(query);
  const from = jest.fn().mockReturnValue({ select });
  jest.mocked(createClient).mockReturnValue({ from } as never);

  const response = await GET(new NextRequest('http://localhost/api/events/public'));

  expect(response.status).toBe(200);
  const selection = select.mock.calls[0][0] as string;
  expect(selection).toContain(PUBLIC_EVENT_RSVP_SELECT.trim());
  expect(selection).toContain(EVENT_GUEST_RSVP_SELECT);
  expect(selection).not.toMatch(/\bnote\b|\bguest_email\b/);
  expect(selection).not.toMatch(/\bwaitlisted_at\b/);
  expect(query.order.mock.calls).toEqual([
    ['starts_at', { ascending: true }],
    ['id', { ascending: true }],
  ]);
});

it('filters public events by group when group_id is provided', async () => {
  const query: { eq: jest.Mock; order: jest.Mock } = { eq: jest.fn(), order: jest.fn() };
  query.order.mockReturnValueOnce(query).mockResolvedValueOnce({ data: [], error: null });
  query.eq.mockImplementation(() => query);
  jest.mocked(createClient).mockReturnValue({
    from: jest.fn().mockReturnValue({ select: jest.fn().mockReturnValue(query) }),
  } as never);

  const response = await GET(new NextRequest(
    'http://localhost/api/events/public?group_id=11111111-1111-4111-8111-111111111111',
  ));

  expect(response.status).toBe(200);
  expect(query.eq).toHaveBeenCalledWith('is_public', true);
  expect(query.eq).toHaveBeenCalledWith('group_id', '11111111-1111-4111-8111-111111111111');
});

it('rejects malformed group filters consistently with the PostgreSQL route', async () => {
  const response = await GET(new NextRequest(
    'http://localhost/api/events/public?group_id=not-a-uuid',
  ));

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Expected a UUID' });
  expect(createClient).not.toHaveBeenCalled();
});
