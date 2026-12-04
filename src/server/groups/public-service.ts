import { createClient } from '@supabase/supabase-js';
import { getPrisma } from '@/server/data/prisma';
import { GAMES } from '@/lib/games';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Server missing Supabase service credentials');
  return createClient(url, key);
}

function applicationText(value: unknown, maximum: number, required = false): string | null {
  if (value === null || value === undefined || value === '') {
    if (required) throw new MemberRequestError(400, 'Discord username is required');
    return null;
  }
  if (typeof value !== 'string' || value.length > maximum || value.includes('\0')) {
    throw new MemberRequestError(400, 'Invalid application field');
  }
  const trimmed = value.trim();
  if (required && !trimmed) throw new MemberRequestError(400, 'Discord username is required');
  return trimmed || null;
}

function applicationPayload(value: unknown) {
  const input = memberObject(value);
  const allowed = new Set([
    'group_id', 'game_slug', 'discord_username', 'character_name',
    'primary_class', 'experience', 'availability', 'message',
  ]);
  if (Object.keys(input).some(key => !allowed.has(key))) {
    throw new MemberRequestError(400, 'Unsupported application fields');
  }

  const groupId = memberId(input.group_id);
  const rawGame = input.game_slug === 'star-citizen' ? 'starcitizen' : input.game_slug;
  if (typeof rawGame !== 'string' || !Object.hasOwn(GAMES, rawGame)) {
    throw new MemberRequestError(400, 'Invalid game');
  }
  return {
    groupId,
    gameSlug: rawGame,
    discord_username: applicationText(input.discord_username, 100, true)!,
    character_name: applicationText(input.character_name, 100),
    primary_class: applicationText(input.primary_class, 100),
    experience: applicationText(input.experience, 5000),
    availability: applicationText(input.availability, 2000),
    message: applicationText(input.message, 10000),
  };
}

function applicationGameEnabled(gameSlug: string, configuredGames: Array<{ game_slug: string; archived: boolean | null }>) {
  if (configuredGames.length === 0) return true;
  const aliases = gameSlug === 'starcitizen' ? ['starcitizen', 'star-citizen'] : [gameSlug];
  return configuredGames.some(game => aliases.includes(game.game_slug) && !game.archived);
}

export async function submitLegacyRecruitmentApplication(value: unknown) {
  const application = applicationPayload(value);
  const supabase = getSupabaseAdmin();
  const { data: group, error: groupError } = await supabase.from('groups')
    .select('id, is_public, recruitment_open')
    .eq('id', application.groupId)
    .maybeSingle();
  if (groupError) throw new Error(`Failed to validate recruitment group: ${groupError.message}`);
  if (!group) throw new MemberRequestError(404, 'Group not found');
  if (!group.is_public) throw new MemberRequestError(403, 'Group is not public');
  if (!group.recruitment_open) throw new MemberRequestError(409, 'Recruitment is closed');

  const { data: configuredGames, error: gamesError } = await supabase.from('group_games')
    .select('game_slug, archived')
    .eq('group_id', application.groupId);
  if (gamesError) throw new Error(`Failed to validate recruitment game: ${gamesError.message}`);
  if (!configuredGames) throw new Error('Failed to load configured recruitment games');
  if (!applicationGameEnabled(application.gameSlug, configuredGames)) {
    throw new MemberRequestError(409, 'This game is not accepting applications');
  }

  const { groupId, gameSlug, ...fields } = application;
  const { error: insertError } = await supabase.from('recruitment_applications').insert({
    group_id: groupId,
    game_slug: gameSlug,
    user_id: null,
    ...fields,
  });
  if (insertError) throw new Error(`Failed to submit recruitment application: ${insertError.message}`);
  return { success: true };
}

export async function readStandalonePublicGroup(slug: string) {
  if (!slug.trim() || slug.length > 100) throw new MemberRequestError(400, 'Invalid group slug');
  const prisma = getPrisma();
  const group = await prisma.groups.findUnique({
    where: { slug },
    select: {
      id: true, name: true, slug: true, is_public: true, recruitment_open: true,
      recruitment_message: true, public_description: true,
    },
  });
  if (!group) throw new MemberRequestError(404, 'Group not found');
  if (!group.is_public) throw new MemberRequestError(403, 'Group is not public');

  const [memberCount, upcomingEvents, characterCount, groupGames] = await Promise.all([
    prisma.group_members.count({
      where: { group_id: group.id, role: { in: ['admin', 'officer', 'member'] } },
    }),
    prisma.events.count({
      where: { group_id: group.id, is_cancelled: false, starts_at: { gte: new Date() } },
    }),
    prisma.members.count({ where: { group_id: group.id } }),
    prisma.group_games.findMany({
      where: { group_id: group.id },
      select: { game_slug: true, archived: true },
    }),
  ]);

  return { clan: group, groupGames, memberCount, characterCount, upcomingEvents };
}

export async function submitStandaloneRecruitmentApplication(value: unknown) {
  const application = applicationPayload(value);
  const prisma = getPrisma();
  return prisma.$transaction(async tx => {
    await groupLock(tx, application.groupId, null);
    await tx.$queryRaw`SELECT id FROM public.groups WHERE id = ${application.groupId}::uuid FOR UPDATE`;
    const group = await tx.groups.findUnique({
      where: { id: application.groupId },
      select: { id: true, is_public: true, recruitment_open: true },
    });
    if (!group) throw new MemberRequestError(404, 'Group not found');
    if (!group.is_public) throw new MemberRequestError(403, 'Group is not public');
    if (!group.recruitment_open) throw new MemberRequestError(409, 'Recruitment is closed');

    const configuredGames = await tx.group_games.findMany({
      where: { group_id: application.groupId },
      select: { game_slug: true, archived: true },
    });
    if (!applicationGameEnabled(application.gameSlug, configuredGames)) {
      throw new MemberRequestError(409, 'This game is not accepting applications');
    }

    const { groupId, gameSlug, ...fields } = application;
    await tx.recruitment_applications.create({
      data: { group_id: groupId, game_slug: gameSlug, user_id: null, ...fields },
    });
    return { success: true };
  }, { timeout: 10000 });
}
