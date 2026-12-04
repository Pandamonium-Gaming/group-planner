import { Prisma, type Prisma as PrismaTypes } from '@prisma/client';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

const allianceFields = new Set(['name', 'description', 'is_public', 'max_guilds']);

function isOfficer(role: string | null | undefined) {
  return role === 'admin' || role === 'officer';
}

function isGroupMember(role: string | null | undefined) {
  return isOfficer(role) || role === 'member';
}

async function groupSnapshot(tx: PrismaTypes.TransactionClient, userId: string, groupId: string) {
  return getGroupPermissionsSnapshot(groupId, [userId], tx);
}

export function validateAlliance(input: Record<string, unknown>, partial: boolean) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !allianceFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid alliance fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'name') {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, 'Invalid alliance name');
      }
      changes.name = value.trim();
    } else if (key === 'description') {
      if (value !== null && (typeof value !== 'string' || value.length > 500 || value.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid alliance description');
      }
      changes.description = typeof value === 'string' ? value.trim() || null : null;
    } else if (key === 'is_public') {
      if (typeof value !== 'boolean') throw new MemberRequestError(400, 'Invalid alliance visibility');
      changes.is_public = value;
    } else if (key === 'max_guilds') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 2 || value > 100) {
        throw new MemberRequestError(400, 'Alliance capacity must be between 2 and 100');
      }
      changes.max_guilds = value;
    }
  }
  if (!partial && !('name' in changes)) throw new MemberRequestError(400, 'Alliance name is required');
  return changes;
}

async function lockAlliance(tx: PrismaTypes.TransactionClient, allianceId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`alliance:${allianceId}`}, 0))`);
}

async function getMembership(tx: PrismaTypes.TransactionClient, allianceId: string, groupId: string) {
  return tx.alliance_members.findUnique({
    where: { alliance_id_group_id: { alliance_id: allianceId, group_id: groupId } },
  });
}

async function findLeaderAlliance(tx: PrismaTypes.TransactionClient, userId: string, groupId: string, allianceId: string) {
  const alliance = await tx.alliances.findUnique({ where: { id: allianceId } });
  if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
  if (alliance.leader_group_id !== groupId || !isOfficer((await groupSnapshot(tx, userId, groupId))?.role)) {
    throw new MemberRequestError(403, 'Forbidden');
  }
  return alliance;
}

export async function readStandaloneAlliances(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  return getPrisma().$transaction(async tx => {
    const snapshot = await groupSnapshot(tx, userId, groupId);
    if (!isGroupMember(snapshot?.role)) throw new MemberRequestError(403, 'Forbidden');
    const memberships = await tx.alliance_members.findMany({
      where: { group_id: groupId, status: { in: ['active', 'pending'] } },
      include: {
        alliances: {
          include: {
            alliance_members: {
              include: { groups_alliance_members_group_idTogroups: { select: { name: true, slug: true } } },
            },
          },
        },
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });
    return {
      alliances: memberships.map(({ alliances: alliance }) => {
        const { alliance_members, ...allianceData } = alliance;
        return {
          ...allianceData,
          members: alliance_members.map(({ groups_alliance_members_group_idTogroups: group, ...member }) => ({
            ...member,
            clan: group ? { name: group.name, slug: group.slug } : undefined,
          })),
        };
      }),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneAlliance(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, userId);

    if (body.action === 'create_alliance') {
      if (!isOfficer((await groupSnapshot(tx, userId, groupId))?.role)) {
        throw new MemberRequestError(403, 'Only group Officers and Admins can create alliances');
      }
      const current = await tx.alliance_members.findFirst({
        where: { group_id: groupId, status: 'active' },
        select: { id: true },
      });
      if (current) throw new MemberRequestError(409, 'This group already leads or belongs to an alliance');
      const changes = validateAlliance(memberObject(body.alliance), false);
      const alliance = await tx.alliances.create({
        data: {
          name: changes.name as string,
          description: changes.description as string | null | undefined,
          is_public: (changes.is_public as boolean | undefined) ?? true,
          max_guilds: (changes.max_guilds as number | undefined) ?? 10,
          leader_group_id: groupId,
        },
      });
      await tx.alliance_members.create({
        data: {
          alliance_id: alliance.id,
          group_id: groupId,
          status: 'active',
          is_founder: true,
          can_invite: true,
          can_create_events: true,
          joined_at: new Date(),
        },
      });
      return alliance;
    }

    if (body.action === 'update_alliance' || body.action === 'dissolve_alliance') {
      const allianceId = memberId(body.alliance_id);
      const alliance = await findLeaderAlliance(tx, userId, groupId, allianceId);
      await lockAlliance(tx, alliance.id);
      if (body.action === 'dissolve_alliance') {
        await tx.alliances.delete({ where: { id: alliance.id } });
        return { success: true };
      }
      const changes = validateAlliance(memberObject(body.changes), true);
      const activeAndPending = await tx.alliance_members.count({
        where: { alliance_id: alliance.id, status: { in: ['active', 'pending'] } },
      });
      if (typeof changes.max_guilds === 'number' && changes.max_guilds < activeAndPending) {
        throw new MemberRequestError(409, 'Alliance capacity cannot be below its current membership');
      }
      return tx.alliances.update({
        where: { id: alliance.id },
        data: { ...changes, updated_at: new Date() } as PrismaTypes.alliancesUpdateInput,
      });
    }

    if (body.action === 'invite_group') {
      const allianceId = memberId(body.alliance_id);
      const targetGroupId = memberId(body.target_group_id);
      const alliance = await tx.alliances.findUnique({ where: { id: allianceId } });
      if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
      await lockAlliance(tx, alliance.id);
      const inviter = await getMembership(tx, alliance.id, groupId);
      if (!inviter || inviter.status !== 'active' || !inviter.can_invite) {
        throw new MemberRequestError(403, 'This group cannot invite members to the alliance');
      }
      if (!isGroupMember((await groupSnapshot(tx, userId, groupId))?.role)) {
        throw new MemberRequestError(403, 'Forbidden');
      }
      if (!await tx.groups.findUnique({ where: { id: targetGroupId }, select: { id: true } })) {
        throw new MemberRequestError(404, 'Target group not found');
      }
      if (targetGroupId === groupId) throw new MemberRequestError(400, 'A group cannot invite itself');
      const current = await getMembership(tx, alliance.id, targetGroupId);
      if (current && current.status !== 'dissolved') {
        throw new MemberRequestError(409, 'This group already has an alliance invitation or membership');
      }
      const count = await tx.alliance_members.count({
        where: { alliance_id: alliance.id, status: { in: ['active', 'pending'] } },
      });
      if (count >= (alliance.max_guilds ?? 10)) throw new MemberRequestError(409, 'Alliance membership limit reached');
      if (current) {
        return tx.alliance_members.update({
          where: { id: current.id },
          data: {
            status: 'pending', invited_by: groupId, joined_at: null, left_at: null,
            is_founder: false, can_invite: false, can_create_events: false,
          },
        });
      }
      return tx.alliance_members.create({
        data: { alliance_id: alliance.id, group_id: targetGroupId, status: 'pending', invited_by: groupId },
      });
    }

    if (body.action === 'respond_to_invite') {
      const membershipId = memberId(body.member_id);
      const membership = await tx.alliance_members.findFirst({
        where: { id: membershipId, group_id: groupId },
      });
      if (!membership || membership.status !== 'pending') throw new MemberRequestError(404, 'Pending invitation not found');
      if (!isOfficer((await groupSnapshot(tx, userId, groupId))?.role)) {
        throw new MemberRequestError(403, 'Only group Officers and Admins can respond to alliance invitations');
      }
      const alliance = await tx.alliances.findUnique({ where: { id: membership.alliance_id } });
      if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
      await lockAlliance(tx, alliance.id);
      if (body.accept === true) {
        const count = await tx.alliance_members.count({
          where: { alliance_id: alliance.id, status: { in: ['active', 'pending'] } },
        });
        if (count > (alliance.max_guilds ?? 10)) {
          throw new MemberRequestError(409, 'Alliance membership limit reached');
        }
        return tx.alliance_members.update({
          where: { id: membership.id },
          data: { status: 'active', joined_at: new Date(), left_at: null },
        });
      }
      if (body.accept !== false) throw new MemberRequestError(400, 'Invitation response must accept or decline');
      return tx.alliance_members.update({
        where: { id: membership.id },
        data: { status: 'dissolved', joined_at: null, left_at: new Date() },
      });
    }

    if (body.action === 'leave_alliance') {
      const allianceId = memberId(body.alliance_id);
      const membership = await getMembership(tx, allianceId, groupId);
      if (!membership || membership.status !== 'active') throw new MemberRequestError(404, 'Active alliance membership not found');
      const alliance = await tx.alliances.findUnique({ where: { id: allianceId } });
      if (!alliance) throw new MemberRequestError(404, 'Alliance not found');
      if (alliance.leader_group_id === groupId) throw new MemberRequestError(400, 'The leading group must dissolve the alliance');
      if (!isOfficer((await groupSnapshot(tx, userId, groupId))?.role)) {
        throw new MemberRequestError(403, 'Only group Officers and Admins can leave an alliance');
      }
      return tx.alliance_members.update({
        where: { id: membership.id },
        data: { status: 'dissolved', left_at: new Date() },
      });
    }

    if (body.action === 'update_member_permissions') {
      const membershipId = memberId(body.member_id);
      const membership = await tx.alliance_members.findUnique({ where: { id: membershipId } });
      if (!membership) throw new MemberRequestError(404, 'Alliance membership not found');
      await findLeaderAlliance(tx, userId, groupId, membership.alliance_id);
      if (membership.status !== 'active') throw new MemberRequestError(400, 'Only active members can receive permissions');
      if (typeof body.can_invite !== 'boolean' || typeof body.can_create_events !== 'boolean') {
        throw new MemberRequestError(400, 'Both alliance permissions must be booleans');
      }
      return tx.alliance_members.update({
        where: { id: membership.id },
        data: { can_invite: body.can_invite, can_create_events: body.can_create_events },
      });
    }

    throw new MemberRequestError(400, 'Unsupported alliance action');
  });
}
