import { NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GET, POST } from '@/app/api/group/members/route';
import { MemberRequestError, mutateStandaloneMember, readStandaloneMembers } from '../member-service';
import { deliverStandaloneWebhook } from '@/server/discord-postgres';

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }) },
}));
jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/authStack', () => ({ getServerAuthStack: () => 'v2' }));
jest.mock('@/server/discord-postgres', () => ({ deliverStandaloneWebhook: jest.fn() }));
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn() }));
jest.mock('../member-service', () => ({
  MemberRequestError: class extends Error {
    constructor(public status: number, message: string, public code?: string) { super(message); }
  },
  mutateStandaloneMember: jest.fn(), readStandaloneMembers: jest.fn(),
}));

const { auth: mockAuth } = jest.requireMock('@/auth') as { auth: jest.Mock };
const mockRead = jest.mocked(readStandaloneMembers);
const mockMutate = jest.mocked(mutateStandaloneMember);
const originalBackend = process.env.APP_DATA_BACKEND;

function request(body: unknown = {}, invalidJson = false) {
  return {
    nextUrl: new URL('http://localhost/api/group/members?group_id=group-1&view=self'),
    json: async () => { if (invalidJson) throw new SyntaxError('Invalid JSON'); return body; },
  } as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_DATA_BACKEND = 'postgres';
  mockAuth.mockResolvedValue({ user: { id: 'signed-user' } });
  jest.mocked(deliverStandaloneWebhook).mockResolvedValue({ success: true });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  if (originalBackend === undefined) delete process.env.APP_DATA_BACKEND;
  else process.env.APP_DATA_BACKEND = originalBackend;
  jest.restoreAllMocks();
});

it('denies unauthenticated reads and writes without creating remote clients', async () => {
  mockAuth.mockResolvedValue(null);
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request())).status).toBe(401);
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockMutate).not.toHaveBeenCalled();
  expect(createClient).not.toHaveBeenCalled();
});

it('uses only the signed identity for reads and mutations', async () => {
  mockRead.mockResolvedValue({ membership: null });
  mockMutate.mockResolvedValue({ success: true });
  expect((await GET(request())).status).toBe(200);
  const payload = { action: 'apply', group_id: 'group-1', user_id: 'spoofed-user' };
  expect((await POST(request(payload))).status).toBe(200);
  expect(mockRead).toHaveBeenCalledWith('signed-user', expect.objectContaining({ view: 'self' }));
  expect(mockMutate).toHaveBeenCalledWith('signed-user', payload);
  expect(createClient).not.toHaveBeenCalled();
});

it('reports malformed requests, domain denials and unexpected database failures explicitly', async () => {
  expect((await POST(request({}, true))).status).toBe(400);
  mockRead.mockRejectedValue(new MemberRequestError(403, 'Forbidden'));
  expect((await GET(request())).status).toBe(403);
  mockMutate.mockRejectedValue(new Error('Private database detail'));
  const result = await POST(request());
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ error: 'Member request failed' });
  expect(createClient).not.toHaveBeenCalled();
});

it('preserves the released stale-game error code without a remote retry', async () => {
  mockMutate.mockRejectedValue(new MemberRequestError(409, 'This game is no longer enabled for the group', 'game_not_enabled'));
  const result = await POST(request());
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({ error: 'This game is no longer enabled for the group', code: 'game_not_enabled' });
  expect(createClient).not.toHaveBeenCalled();
});

it('sends and logs the configured welcome after successful standalone membership approval', async () => {
  const welcome = {
    groupId: 'group-1',
    membershipId: 'membership-1',
    groupName: 'Guild',
    webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/private-token',
    welcomeEnabled: true,
    discordId: 'discord-user',
    discordUsername: 'member',
    gameSlug: 'wowforever',
  };
  mockMutate.mockResolvedValue({ success: true, welcome });
  const response = await POST(request({ action: 'accept_member', group_id: 'group-1', membership_id: 'membership-1' }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(deliverStandaloneWebhook).toHaveBeenCalledWith('signed-user', {
    groupId: 'group-1', gameSlug: 'wowforever', kind: 'welcome', subjectId: 'membership-1',
  }, welcome.webhookUrl, expect.objectContaining({
    content: expect.stringContaining('<@discord-user>'),
    embeds: expect.any(Array),
  }));
  expect(createClient).not.toHaveBeenCalled();
});

it('does not send a welcome when no configured destination or user Discord ID exists', async () => {
  mockMutate.mockResolvedValue({
    success: true,
    welcome: {
      groupId: 'group-1', membershipId: 'membership-1', groupName: 'Guild',
      webhookUrl: null, welcomeEnabled: true, discordId: null, discordUsername: null, gameSlug: 'aoc',
    },
  });
  expect((await POST(request({ action: 'accept_member', group_id: 'group-1', membership_id: 'membership-1' }))).status).toBe(200);
  expect(deliverStandaloneWebhook).not.toHaveBeenCalled();
});

it('keeps approval successful and logs delivery errors after the membership is committed', async () => {
  mockMutate.mockResolvedValue({
    success: true,
    welcome: {
      groupId: 'group-1', membershipId: 'membership-1', groupName: 'Guild',
      webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/private-token',
      welcomeEnabled: true, discordId: 'discord-user', discordUsername: 'member', gameSlug: 'aoc',
    },
  });
  jest.mocked(deliverStandaloneWebhook).mockRejectedValueOnce(new Error('Delivery log unavailable'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const response = await POST(request({ action: 'accept_member', group_id: 'group-1', membership_id: 'membership-1' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(log).toHaveBeenCalled();
  } finally { log.mockRestore(); }
});

it('keeps approval successful and logs a disabled welcome delivery', async () => {
  mockMutate.mockResolvedValue({
    success: true,
    welcome: {
      groupId: 'group-1', membershipId: 'membership-1', groupName: 'Guild',
      webhookUrl: 'https://discord.com/api/webhooks/123456789012345678/private-token',
      welcomeEnabled: true, discordId: 'discord-user', discordUsername: 'member', gameSlug: 'aoc',
    },
  });
  jest.mocked(deliverStandaloneWebhook).mockResolvedValueOnce({
    success: false, skipped: false, error: 'Standalone Discord webhook delivery is disabled',
  });
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const response = await POST(request({ action: 'accept_member', group_id: 'group-1', membership_id: 'membership-1' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(log).toHaveBeenCalledWith(
      '[members] Membership approved, but Discord welcome failed:',
      'Standalone Discord webhook delivery is disabled',
    );
  } finally { log.mockRestore(); }
});
