import { getGroupPermissionsSnapshot } from '@/server/permissions/group-permissions-service';
import { getPrisma } from '@/server/data/prisma';
import { groupLock, MemberRequestError, memberId, memberObject } from './member-request';
import type { PartyRole } from '@/lib/types';

const partyFields = new Set([
  'name', 'description', 'tanks_needed', 'clerics_needed', 'bards_needed',
  'ranged_dps_needed', 'melee_dps_needed',
]);
const partyRoles = new Set<PartyRole>(['tank', 'cleric', 'bard', 'ranged_dps', 'melee_dps']);

export function validatePartyChanges(input: Record<string, unknown>, allowPartial: boolean) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some(key => !partyFields.has(key))) {
    throw new MemberRequestError(400, 'Invalid party fields');
  }
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'name') {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\u0000-\u001f]/.test(value)) {
        throw new MemberRequestError(400, 'Invalid party name');
      }
      changes.name = value.trim();
    } else if (key === 'description') {
      if (value !== null && (typeof value !== 'string' || value.length > 2000 || value.includes('\0'))) {
        throw new MemberRequestError(400, 'Invalid party description');
      }
      changes.description = typeof value === 'string' ? value.trim() || null : null;
    } else {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 40) {
        throw new MemberRequestError(400, 'Invalid party requirement');
      }
      changes[key] = value;
    }
  }
  if (!allowPartial && !['name', 'tanks_needed', 'clerics_needed', 'bards_needed', 'ranged_dps_needed', 'melee_dps_needed']
    .every(field => field in changes)) {
    throw new MemberRequestError(400, 'Party name and role requirements are required');
  }
  return changes;
}

async function permissionsFor(tx: Parameters<typeof getGroupPermissionsSnapshot>[2], userId: string, groupId: string) {
  const snapshot = await getGroupPermissionsSnapshot(groupId, [userId], tx);
  if (!snapshot) throw new MemberRequestError(403, 'Forbidden');
  return snapshot.permissions;
}

export function canEdit(createdBy: string | null, userId: string, permissions: string[]) {
  return (createdBy === userId && permissions.includes('parties_edit_own')) || permissions.includes('parties_edit_any');
}

export async function readStandaloneParties(userId: string, groupIdInput: string) {
  const groupId = memberId(groupIdInput);
  return getPrisma().$transaction(async tx => {
    const permissions = await permissionsFor(tx, userId, groupId);
    if (!permissions.includes('parties_read')) throw new MemberRequestError(403, 'Forbidden');
    return tx.parties.findMany({
      where: { group_id: groupId },
      include: { party_roster: true },
      orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
    });
  }, { isolationLevel: 'RepeatableRead' });
}

export async function mutateStandaloneParty(userId: string, input: unknown) {
  const body = memberObject(input);
  const groupId = memberId(body.group_id);
  const action = body.action;
  const database = getPrisma();
  return database.$transaction(async tx => {
    await groupLock(tx, groupId, userId);
    const permissions = await permissionsFor(tx, userId, groupId);

    if (action === 'create_party') {
      if (!permissions.includes('parties_create')) throw new MemberRequestError(403, 'Forbidden');
      const changes = validatePartyChanges(memberObject(body.party), false);
      const party = await tx.parties.create({ data: {
        group_id: groupId,
        created_by: userId,
        name: changes.name as string,
        description: changes.description as string | null | undefined,
        tanks_needed: changes.tanks_needed as number,
        clerics_needed: changes.clerics_needed as number,
        bards_needed: changes.bards_needed as number,
        ranged_dps_needed: changes.ranged_dps_needed as number,
        melee_dps_needed: changes.melee_dps_needed as number,
      } });
      return { party };
    }

    const partyId = memberId(body.party_id);
    const party = await tx.parties.findFirst({ where: { id: partyId, group_id: groupId } });
    if (!party) throw new MemberRequestError(404, 'Party not found');
    const canManage = canEdit(party.created_by, userId, permissions);

    if (action === 'update_party') {
      if (!canManage) throw new MemberRequestError(403, 'Forbidden');
      const changes = validatePartyChanges(memberObject(body.changes), true);
      return tx.parties.update({ where: { id: partyId }, data: { ...changes, updated_at: new Date() } });
    }
    if (action === 'delete_party') {
      const canDelete = (party.created_by === userId && permissions.includes('parties_delete_own'))
        || permissions.includes('parties_delete_any');
      if (!canDelete) throw new MemberRequestError(403, 'Forbidden');
      await tx.parties.delete({ where: { id: partyId } });
      return { success: true };
    }
    if (!canManage) throw new MemberRequestError(403, 'Forbidden');

    if (action === 'assign_character') {
      const characterId = memberId(body.character_id);
      if (typeof body.role !== 'string' || !partyRoles.has(body.role as PartyRole)) {
        throw new MemberRequestError(400, 'Invalid party role');
      }
      const character = await tx.members.findFirst({
        where: { id: characterId, group_id: groupId },
        select: { id: true },
      });
      if (!character) throw new MemberRequestError(404, 'Character not found in this group');
      return tx.party_roster.upsert({
        where: { party_id_character_id: { party_id: partyId, character_id: characterId } },
        create: { party_id: partyId, character_id: characterId, role: body.role, assigned_at: new Date() },
        update: { role: body.role, assigned_at: new Date() },
      });
    }

    const characterId = memberId(body.character_id);
    const roster = await tx.party_roster.findFirst({ where: { party_id: partyId, character_id: characterId } });
    if (!roster) throw new MemberRequestError(404, 'Party roster entry not found');
    if (action === 'remove_character') {
      await tx.party_roster.delete({ where: { id: roster.id } });
      return { success: true };
    }
    if (action === 'update_roster_role') {
      if (typeof body.role !== 'string' || !partyRoles.has(body.role as PartyRole)) {
        throw new MemberRequestError(400, 'Invalid party role');
      }
      return tx.party_roster.update({ where: { id: roster.id }, data: { role: body.role } });
    }
    if (action === 'toggle_confirmed') {
      if (typeof body.confirmed !== 'boolean') throw new MemberRequestError(400, 'Invalid confirmation flag');
      return tx.party_roster.update({ where: { id: roster.id }, data: { is_confirmed: body.confirmed } });
    }
    throw new MemberRequestError(400, 'Unsupported party action');
  });
}
