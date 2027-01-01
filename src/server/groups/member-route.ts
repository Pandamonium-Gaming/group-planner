import { NextRequest, NextResponse } from 'next/server';
import { MemberRequestError, mutateStandaloneMember, readStandaloneMembers } from './member-service';
import type { StandaloneMemberWelcome } from './member-service';
import { deliverStandaloneWebhook } from '@/server/discord-postgres';
import { getRequestUser } from '@/server/auth/request-user';

function isStandaloneMemberWelcome(value: unknown): value is StandaloneMemberWelcome {
  return value !== null && typeof value === 'object'
    && 'groupId' in value && typeof value.groupId === 'string'
    && 'membershipId' in value && typeof value.membershipId === 'string'
    && 'groupName' in value && typeof value.groupName === 'string'
    && 'webhookUrl' in value && (typeof value.webhookUrl === 'string' || value.webhookUrl === null)
    && 'welcomeEnabled' in value && typeof value.welcomeEnabled === 'boolean'
    && 'discordId' in value && (typeof value.discordId === 'string' || value.discordId === null)
    && 'discordUsername' in value && (typeof value.discordUsername === 'string' || value.discordUsername === null)
    && 'gameSlug' in value && typeof value.gameSlug === 'string';
}

function welcomePayload(notification: StandaloneMemberWelcome) {
  const isStarCitizen = notification.gameSlug === 'starcitizen';
  return {
    content: isStarCitizen
      ? `🚀 <@${notification.discordId}> Your request to join **${notification.groupName}** squadron has been approved!`
      : `🎉 <@${notification.discordId}> Your request to join **${notification.groupName}** has been approved!`,
    embeds: [{
      title: isStarCitizen ? '🚀 Welcome to the Squadron!' : '🎉 Welcome to the Group!',
      description: isStarCitizen
        ? `Welcome ${notification.discordUsername || `<@${notification.discordId}>`}! We're thrilled to have you join our squadron.`
        : `Welcome ${notification.discordUsername || `<@${notification.discordId}>`}! We're excited to have you join us.`,
      color: isStarCitizen ? 0xff6600 : 0x22c55e,
      footer: { text: isStarCitizen ? 'Star Citizen Squadron Planner' : 'Group Planner' },
      timestamp: new Date().toISOString(),
    }],
  };
}

function failure(error: unknown) {
  if (error instanceof MemberRequestError) {
    console.warn('[members] Standalone request rejected:', error.message);
    return NextResponse.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status });
  }
  console.error('[members] Standalone database request failed:', error);
  return NextResponse.json({ error: 'Member request failed' }, { status: 500 });
}

export async function getStandaloneMembers(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const query = request.nextUrl.searchParams;
    return NextResponse.json(await readStandaloneMembers(user.id, {
      groupId: query.get('group_id') || '', gameSlug: query.get('game_slug') || 'aoc',
      view: query.get('view') || 'characters', includePending: query.get('include_pending') === 'true',
    }));
  } catch (error) { return failure(error); }
}

export async function postStandaloneMember(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    let payload: unknown;
    try { payload = await request.json(); } catch { throw new MemberRequestError(400, 'Invalid JSON body'); }
    const result = await mutateStandaloneMember(user.id, payload);
    if (result && typeof result === 'object' && 'welcome' in result && isStandaloneMemberWelcome(result.welcome)) {
      const welcome = result.welcome;
      if (welcome.webhookUrl && welcome.discordId && welcome.welcomeEnabled) {
        try {
          const delivery = await deliverStandaloneWebhook(user.id, {
            groupId: welcome.groupId,
            gameSlug: welcome.gameSlug,
            kind: 'welcome',
            subjectId: welcome.membershipId,
          }, welcome.webhookUrl, welcomePayload(welcome));
          if (!delivery.success) console.error('[members] Membership approved, but Discord welcome failed:', delivery.error);
        } catch (error) {
          console.error('[members] Membership approved, but Discord welcome could not be recorded:', error);
        }
      }
      return NextResponse.json({ success: true });
    }
    return NextResponse.json(result);
  } catch (error) { return failure(error); }
}
