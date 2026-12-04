import type { Prisma, node_type as PrismaNodeType } from '@prisma/client';
import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import type { NodeStage, NodeType } from '@/lib/types';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';

const nodeTypes = new Set<NodeType>(['divine', 'economic', 'military', 'scientific']);
const citizenshipFields = new Set([
  'node_name', 'node_type', 'node_stage', 'region', 'is_mayor', 'is_council_member',
]);

function isOfficer(role: string | null | undefined) {
  return role === 'admin' || role === 'officer';
}

function isGroupMember(role: string | null | undefined) {
  return isOfficer(role) || role === 'member';
}

export function validateCitizenship(input: Record<string, unknown>) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !citizenshipFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid citizenship fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'node_name') {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, 'Invalid node name');
      }
      changes.node_name = value.trim();
    } else if (key === 'node_type') {
      if (typeof value !== 'string' || !nodeTypes.has(value as NodeType)) {
        throw new MemberRequestError(400, 'Invalid node type');
      }
      changes.node_type = value as PrismaNodeType;
    } else if (key === 'node_stage') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 6) {
        throw new MemberRequestError(400, 'Node stage must be between 0 and 6');
      }
      changes.node_stage = value as NodeStage;
    } else if (key === 'region') {
      if (value !== null && (typeof value !== 'string' || value.length > 100 || value.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid region');
      }
      changes.region = typeof value === 'string' ? value.trim() || null : null;
    } else if (key === 'is_mayor' || key === 'is_council_member') {
      if (typeof value !== 'boolean') throw new MemberRequestError(400, `Invalid ${key} flag`);
      changes[key] = value;
    }
  }
  for (const required of ['node_name', 'node_type', 'node_stage']) {
    if (!(required in changes)) throw new MemberRequestError(400, `Citizenship ${required} is required`);
  }
  return changes;
}

export async function readStandaloneCitizenships(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  return getPrisma().$transaction(async tx => {
    const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
    if (!isGroupMember(snapshot?.role)) throw new MemberRequestError(403, 'Forbidden');
    const rows = await tx.node_citizenships.findMany({
      where: { members: { group_id: groupId } },
      orderBy: [{ node_name: 'asc' }, { character_id: 'asc' }],
    });
    return {
      citizenships: rows.map(row => ({
        ...row,
        region: row.region || undefined,
        is_mayor: row.is_mayor ?? false,
        is_council_member: row.is_council_member ?? false,
      })),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneCitizenship(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const characterId = memberId(body.character_id);
  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
    const character = await tx.members.findFirst({
      where: { id: characterId, group_id: groupId },
      select: { id: true, user_id: true },
    });
    if (!character) throw new MemberRequestError(404, 'Character not found in this group');
    if (character.user_id !== userId && !isOfficer(snapshot?.role)) {
      throw new MemberRequestError(403, 'Forbidden');
    }

    if (body.action === 'set_citizenship') {
      const changes = validateCitizenship(memberObject(body.citizenship));
      return tx.node_citizenships.upsert({
        where: { character_id: character.id },
        create: {
          ...changes,
          character_id: character.id,
        } as Prisma.node_citizenshipsUncheckedCreateInput,
        update: {
          ...changes,
          updated_at: new Date(),
        } as Prisma.node_citizenshipsUpdateInput,
      });
    }

    if (body.action === 'remove_citizenship') {
      await tx.node_citizenships.deleteMany({ where: { character_id: character.id } });
      return { success: true };
    }

    throw new MemberRequestError(400, 'Unsupported citizenship action');
  });
}
