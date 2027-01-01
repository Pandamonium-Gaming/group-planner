import { type Prisma, race, archetype } from '@prisma/client';
import { getPrisma } from '@/server/data/prisma';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getRoleHierarchy, type GroupRole } from '@/lib/permissions';
import { getWowForeverFaction, isValidWowForeverSelection, resetChangedWowProfessionRanks } from '@/games/wowforever/config';
import { isValidWowSkills } from '@/games/wowforever/config/skills';
import { PROFESSION_BY_ID } from '@/lib/professions';
import { isStarCitizenSlug } from '@/lib/games';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';
import { subscriberFields, subscriberTier, syncStandaloneSubscriberShips } from './subscriber-service';
import { requireShipMutationAccess } from './ship-service';
export { MemberRequestError, memberId, memberObject } from './member-request';

export interface StandaloneMemberWelcome {
  groupId: string;
  membershipId: string;
  groupName: string;
  webhookUrl: string | null;
  welcomeEnabled: boolean;
  discordId: string | null;
  discordUsername: string | null;
  gameSlug: string;
}

function invalid(message: string): never { throw new MemberRequestError(400, message); }
function forbidden(): never { throw new MemberRequestError(403, 'Forbidden'); }
function text(value: unknown, maximum: number, nullable?: false): string;
function text(value: unknown, maximum: number, nullable: true): string | null;
function text(value: unknown, maximum: number, nullable = false): string | null {
  if (nullable && (value === null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f]/.test(value)) invalid('Invalid text field');
  return value.trim();
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) invalid('Invalid numeric field');
  return value;
}
function role(value: unknown): GroupRole {
  if (value !== 'admin' && value !== 'officer' && value !== 'member' && value !== 'trial' && value !== 'pending') invalid('Invalid membership role');
  return value;
}
function game(value: unknown): string {
  if (value !== 'aoc' && value !== 'ror' && value !== 'wowforever' && value !== 'starcitizen') invalid('Invalid game');
  return value;
}

function characterFields(input: Record<string, unknown>, gameSlug: string): Partial<Prisma.membersUncheckedCreateInput> {
  const result: Partial<Prisma.membersUncheckedCreateInput> = {};
  if ('name' in input) result.name = text(input.name, 100);
  if ('level' in input) result.level = integer(input.level, 1, 50);
  if ('is_main' in input) {
    if (typeof input.is_main !== 'boolean') invalid('Invalid main character flag');
    result.is_main = input.is_main;
  }
  if ('user_id' in input) result.user_id = input.user_id === null ? null : memberId(input.user_id);
  if ('rank' in input) result.rank = text(input.rank, 100, true);
  if ('preferred_role' in input) {
    if (input.preferred_role === null) result.preferred_role = [];
    else {
      if (!Array.isArray(input.preferred_role) || input.preferred_role.length > 20
        || !input.preferred_role.every((item): item is string => typeof item === 'string' && item.length <= 50)) invalid('Invalid preferred roles');
      result.preferred_role = input.preferred_role;
    }
  }
  if ('wow_skills' in input) {
    if (!isValidWowSkills(input.wow_skills) || (gameSlug !== 'wowforever' && input.wow_skills.length > 0)) {
      invalid('Invalid WoW skill data');
    }
    result.wow_skills = input.wow_skills.map(({ name, category, rank, current, max }) => ({
      name, category, rank, current, max,
    }));
  }
  if (gameSlug === 'aoc') {
    if ('race' in input) {
      const value = input.race;
      if (value !== null && !Object.values(race).some(item => item === value)) invalid('Invalid race');
      result.race = value as race | null;
    }
    for (const key of ['primary_archetype', 'secondary_archetype'] as const) {
      if (key in input) {
        const value = input[key];
        if (value !== null && !Object.values(archetype).some(item => item === value)) invalid('Invalid archetype');
        result[key] = value as archetype | null;
      }
    }
  }
  if (gameSlug === 'ror') {
    for (const key of ['ror_faction', 'ror_class'] as const) if (key in input) result[key] = text(input[key], 50, true);
  }
  if (gameSlug === 'wowforever') {
    for (const key of ['wow_race', 'wow_faction', 'wow_class', 'wow_main_spec', 'wow_secondary_spec',
      'wow_profession_1', 'wow_profession_2', 'wow_profession_1_rank', 'wow_profession_2_rank'] as const) {
      if (key in input) result[key] = text(input[key], 50, true);
    }
  }
  return result;
}

function validateWow(data: Record<string, unknown>) {
  const optional = (key: string) => typeof data[key] === 'string' ? data[key] : null;
  if (!isValidWowForeverSelection({
    race: optional('wow_race'), faction: optional('wow_faction'), classId: optional('wow_class'),
    mainSpec: optional('wow_main_spec'), secondarySpec: optional('wow_secondary_spec'),
    profession1: optional('wow_profession_1'), profession2: optional('wow_profession_2'),
    profession1Rank: data.wow_profession_1_rank, profession2Rank: data.wow_profession_2_rank,
  }) || (data.wow_race === 'Skyborne' && !getWowForeverFaction('Skyborne', optional('wow_class') || '', optional('wow_faction')))) {
    invalid('Invalid WoW Forever character selection');
  }
}

export async function readStandaloneMembers(userId: string, query: {
  groupId: string; gameSlug?: string; view?: string; includePending?: boolean;
}) {
  const groupId = memberId(query.groupId);
  return getPrisma().$transaction(async tx => {
    const own = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
    if (query.view === 'self') {
      return { membership: own ? { role: own.role, is_creator: own.is_creator, approved_at: own.approved_at } : null };
    }
    if (!own || own.role === 'pending') forbidden();
    if (query.includePending && own.role !== 'admin' && own.role !== 'officer') forbidden();
    if (query.view === 'memberships') {
      const rows = await tx.group_members.findMany({
        where: { group_id: groupId, ...(query.includePending ? {} : { role: { not: 'pending' } }) },
        select: {
          id: true, user_id: true, role: true, guild_rank: true, is_creator: true, applied_at: true, approved_at: true,
          users_group_members_user_idTousers: { select: { display_name: true, discord_username: true, discord_avatar: true } },
        },
        orderBy: [{ role: 'asc' }, { id: 'asc' }],
      });
      return { members: rows.map(({ users_group_members_user_idTousers, ...row }) => ({ ...row, users: users_group_members_user_idTousers })) };
    }
    if (query.view && query.view !== 'characters') invalid('Invalid member view');
    const rows = await tx.members.findMany({
      where: { group_id: groupId, game_slug: game(query.gameSlug || 'aoc') },
      include: { member_professions: true, users: { select: { display_name: true, discord_username: true } } },
      orderBy: [{ is_main: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return { members: rows.map(({ users, ...row }) => ({ ...row, owner: users })) };
  });
}

export async function readStandaloneGroupGames(userId: string, groupId: string) {
  memberId(groupId);
  return getPrisma().$transaction(async tx => {
    const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
    if (!membership || membership.role === 'pending') forbidden();
    return tx.group_games.findMany({ where: { group_id: groupId },
      select: { game_slug: true, archived: true }, orderBy: [{ created_at: 'asc' }, { id: 'asc' }] });
  });
}

export async function mutateStandaloneGroupGame(userId: string, groupId: string, gameSlug: string,
  action: 'add' | 'archive' | 'unarchive') {
  memberId(groupId);
  game(gameSlug);
  if (!['add', 'archive', 'unarchive'].includes(action)) invalid('Unsupported game configuration action');
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const membership = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
    if (membership?.role !== 'admin') forbidden();
    if (action === 'add') {
      await tx.group_games.upsert({ where: { group_id_game_slug: { group_id: groupId, game_slug: gameSlug } },
        create: { group_id: groupId, game_slug: gameSlug, archived: false }, update: { archived: false } });
    } else {
      const result = await tx.group_games.updateMany({ where: { group_id: groupId, game_slug: gameSlug },
        data: { archived: action === 'archive' } });
      if (!result.count) throw new MemberRequestError(404, 'Game configuration not found');
    }
    return { success: true };
  });
}

export async function mutateStandaloneMember(userId: string, body: unknown) {
  const payload = memberObject(body);
  const groupId = memberId(payload.group_id);
  const action = payload.action;
  return getPrisma().$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const group = await tx.groups.findUnique({ where: { id: groupId } });
    if (!group) throw new MemberRequestError(404, 'Group not found');
    const own = await tx.group_members.findUnique({ where: { group_id_user_id: { group_id: groupId, user_id: userId } } });
    if (action === 'apply') {
      if (own) return { success: true };
      const defaultRole = role(group.default_role);
      if (!['member', 'trial'].includes(defaultRole)) throw new MemberRequestError(409, 'Invalid group default role');
      await tx.group_members.create({
        data: { group_id: groupId, user_id: userId, role: group.approval_required ? 'pending' : defaultRole,
          approved_at: group.approval_required ? null : new Date() },
      });
      return { success: true };
    }
    if (action === 'leave' && own) {
      if (own.is_creator || own.role === 'admin') throw new MemberRequestError(409, 'Transfer administration before leaving');
      await tx.group_members.delete({ where: { id: own.id } });
      return { success: true };
    }
    if (!own || own.role === 'pending') forbidden();
    const actorRole = role(own.role);
    const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
    const permits = (permission: string) => snapshot?.permissions.includes(permission) === true;
    const manager = actorRole === 'admin' || actorRole === 'officer';
    const targetMembership = async (targetId: string) => tx.group_members.findUnique({
      where: { group_id_user_id: { group_id: groupId, user_id: targetId } },
    });
    const canManageOwner = async (ownerId: string | null) => {
      if (actorRole === 'admin' || ownerId === userId) return;
      if (actorRole !== 'officer') return;
      const target = ownerId ? await targetMembership(ownerId) : null;
      if (target && !['member', 'trial'].includes(target.role)) forbidden();
    };
    const checkGame = async (gameSlug: string) => {
      const configured = await tx.group_games.findMany({ where: { group_id: groupId }, select: { game_slug: true, archived: true } });
      const matches = (slug: string) => slug === gameSlug || (gameSlug === 'starcitizen' && isStarCitizenSlug(slug));
      if (configured.length && !configured.some(row => matches(row.game_slug))) {
        throw new MemberRequestError(409, 'This game is no longer enabled for the group', 'game_not_enabled');
      }
      if (configured.length && !configured.some(row => matches(row.game_slug) && !row.archived)) {
        throw new MemberRequestError(409, 'Game is disabled or archived');
      }
    };
    if (action === 'create_character') {
      if (!permits('characters_create')) forbidden();
      const gameSlug = game(payload.game_slug || 'aoc');
      await checkGame(gameSlug);
      const input = memberObject(payload.character);
      const ownerId = input.user_id === null ? null : input.user_id === undefined ? userId : memberId(input.user_id);
      if (ownerId !== userId && !manager) forbidden();
      if (ownerId && ownerId !== userId) {
        const target = await targetMembership(ownerId);
        if (!target || target.role === 'pending') forbidden();
        await canManageOwner(ownerId);
      }
      const fields = characterFields(input, gameSlug);
      if (gameSlug === 'starcitizen') Object.assign(fields, subscriberFields(input));
      if (gameSlug === 'wowforever') validateWow({ ...input, ...fields });
      if (input.is_main && ownerId) {
        await tx.members.updateMany({ where: { group_id: groupId, user_id: ownerId, game_slug: gameSlug, is_main: true }, data: { is_main: false } });
      }
      const owner = ownerId ? await tx.public_users.findUnique({ where: { id: ownerId }, select: { discord_id: true } }) : null;
      const character = await tx.members.create({
        data: { ...fields, name: text(input.name, 100), group_id: groupId, game_slug: gameSlug, user_id: ownerId,
          discord_id: owner?.discord_id ?? null },
      });
      if (gameSlug === 'starcitizen' && 'subscriber_tier' in fields) {
        if (character.subscriber_tier) await requireShipMutationAccess(tx, userId, groupId, ownerId, 'subscriber');
        Object.assign(character, await syncStandaloneSubscriberShips(tx, character.id, character.subscriber_tier));
      }
      return { character, subscriberSyncHandled: true };
    }
    if (['update_character', 'delete_character', 'set_profession_rank', 'update_character_rank', 'sync_subscriber_tier'].includes(String(action))) {
      const characterId = memberId(payload.character_id);
      const target = await tx.members.findFirst({ where: { id: characterId, group_id: groupId } });
      if (!target) throw new MemberRequestError(404, 'Character not found');
      await checkGame(target.game_slug);
      await canManageOwner(target.user_id);
      const ownCharacter = target.user_id === userId;
      if (action === 'update_character_rank') {
        if (!manager) forbidden();
      } else if (!permits(`characters_${action === 'delete_character' ? 'delete' : 'edit'}_${ownCharacter ? 'own' : 'any'}`)
        && !(ownCharacter && permits(`characters_${action === 'delete_character' ? 'delete' : 'edit'}_any`))) forbidden();
      if (action === 'sync_subscriber_tier') {
        if (target.game_slug !== 'starcitizen') invalid('Subscriber ships require a Star Citizen character');
        if ('new_tier' in payload && subscriberTier(payload.new_tier) !== target.subscriber_tier) {
          throw new MemberRequestError(409, 'Save the subscriber tier before resynchronizing ships');
        }
        await requireShipMutationAccess(tx, userId, groupId, target.user_id, 'subscriber');
        return { success: true, ...await syncStandaloneSubscriberShips(tx, characterId, target.subscriber_tier) };
      }
      if (action === 'delete_character') {
        await tx.members.delete({ where: { id: characterId } });
        return { success: true };
      }
      if (action === 'set_profession_rank') {
        const profession = text(payload.profession_id, 50);
        if (!profession || !PROFESSION_BY_ID.has(profession) || target.game_slug !== 'aoc') invalid('Invalid profession');
        if (payload.rank === null) await tx.member_professions.deleteMany({ where: { member_id: characterId, profession } });
        else {
          const rankValue = typeof payload.rank === 'string' && /^[1-4]$/.test(payload.rank) ? Number(payload.rank) : payload.rank;
          const data = { rank: integer(rankValue, 1, 4), artisan_level: integer(payload.level ?? 1, 0, 50), quality_score: integer(payload.quality ?? 0, 0, 2147483647) };
          await tx.member_professions.upsert({ where: { member_id_profession: { member_id: characterId, profession } },
            create: { member_id: characterId, profession, ...data }, update: data });
        }
        return { success: true };
      }
      if (action === 'update_character_rank') {
        const rankValue = text(payload.rank, 100, true);
        await tx.members.update({ where: { id: characterId }, data: { rank: rankValue } });
        if (target.user_id) await tx.group_members.updateMany({ where: { group_id: groupId, user_id: target.user_id }, data: { guild_rank: rankValue } });
        return { success: true };
      }
      const raw = memberObject(payload.changes);
      const changes = target.game_slug === 'wowforever' ? resetChangedWowProfessionRanks(raw, target) : raw;
      const fields = characterFields(changes, target.game_slug);
      if (target.game_slug === 'starcitizen') Object.assign(fields, subscriberFields(changes, target.subscriber_ships_month));
      if ('rank' in changes && !manager) forbidden();
      let ownerId = target.user_id;
      if ('user_id' in changes) {
        const requested = changes.user_id === null ? null : memberId(changes.user_id);
        if (requested !== ownerId) {
          if (!manager) forbidden();
          if (requested) {
            const membership = await targetMembership(requested);
            if (!membership || membership.role === 'pending') forbidden();
            await canManageOwner(requested);
          }
          ownerId = requested;
          const owner = ownerId ? await tx.public_users.findUnique({ where: { id: ownerId }, select: { discord_id: true } }) : null;
          fields.discord_id = owner?.discord_id ?? null;
        }
      }
      if (!Object.keys(fields).length) invalid('No character updates provided');
      if (target.game_slug === 'wowforever') validateWow({ ...target, ...changes, ...fields });
      if ((changes.is_main === true || (target.is_main && ownerId !== target.user_id)) && ownerId) {
        await tx.members.updateMany({ where: { group_id: groupId, user_id: ownerId, game_slug: target.game_slug, is_main: true, id: { not: characterId } }, data: { is_main: false } });
      }
      await tx.members.update({ where: { id: characterId }, data: fields });
      if ('rank' in fields && ownerId) {
        await tx.group_members.updateMany({ where: { group_id: groupId, user_id: ownerId }, data: { guild_rank: fields.rank } });
      }
      if (target.game_slug === 'starcitizen' && 'subscriber_tier' in fields && fields.subscriber_tier !== target.subscriber_tier) {
        await requireShipMutationAccess(tx, userId, groupId, ownerId, 'subscriber');
        await syncStandaloneSubscriberShips(tx, characterId, fields.subscriber_tier);
      }
      return { success: true, subscriberSyncHandled: true };
    }
    if (!['accept_member', 'reject_member', 'remove_member', 'update_role', 'update_rank', 'update_user_rank', 'leave'].includes(String(action))) {
      invalid('Unsupported action');
    }
    if (!manager || !permits('settings_edit_roles')) forbidden();
    const target = action === 'update_user_rank'
      ? await targetMembership(memberId(payload.target_user_id))
      : await tx.group_members.findFirst({ where: { id: memberId(payload.membership_id), group_id: groupId } });
    if (!target) throw new MemberRequestError(404, 'Member not found');
    const targetRole = role(target.role);
    if (target.is_creator || target.user_id === userId
      || (actorRole === 'officer' && getRoleHierarchy()[targetRole] >= getRoleHierarchy().officer)) forbidden();
    if (action === 'accept_member') {
      if (targetRole !== 'pending') throw new MemberRequestError(409, 'Membership is not pending');
      const defaultRole = role(group.default_role);
      if (!['member', 'trial'].includes(defaultRole)) throw new MemberRequestError(409, 'Invalid group default role');
      await tx.group_members.update({ where: { id: target.id }, data: { role: defaultRole, approved_at: new Date(), approved_by: userId } });
      const acceptedUser = target.user_id
        ? await tx.public_users.findUnique({
          where: { id: target.user_id },
          select: { discord_id: true, discord_username: true },
        })
        : null;
      const gameSlug = game(payload.game_slug ?? 'aoc');
      return {
        success: true,
        welcome: {
          groupId,
          membershipId: target.id,
          groupName: group.name,
          webhookUrl: group.group_welcome_webhook_url || group.group_webhook_url,
          welcomeEnabled: gameSlug === 'starcitizen'
            ? group.sc_welcome_enabled ?? true
            : group.aoc_welcome_enabled ?? true,
          discordId: acceptedUser?.discord_id ?? null,
          discordUsername: acceptedUser?.discord_username ?? null,
          gameSlug,
        } satisfies StandaloneMemberWelcome,
      };
    } else if (action === 'reject_member' || action === 'remove_member') {
      if (action === 'reject_member' && targetRole !== 'pending') throw new MemberRequestError(409, 'Membership is not pending');
      await tx.group_members.delete({ where: { id: target.id } });
    } else if (action === 'update_role') {
      if (actorRole !== 'admin') forbidden();
      const nextRole = role(payload.role);
      if (nextRole === 'pending' || targetRole === 'pending') invalid('Use the membership approval workflow');
      await tx.group_members.update({ where: { id: target.id }, data: { role: nextRole } });
    } else {
      await tx.group_members.update({ where: { id: target.id }, data: { guild_rank: text(payload.rank, 100, true) } });
    }
    return { success: true };
  }, { timeout: 15000 });
}
