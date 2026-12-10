import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import { mutateStandaloneAlliance, readStandaloneAlliances } from '../../src/server/groups/alliance-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
function resultRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object result');
  return value as Record<string, unknown>;
}

test('standalone alliances enforce leader permissions, invitations, capacity and group scope', { skip: !connectionString }, async () => {
  if (!connectionString) throw new Error('Standalone test database is required');
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.equal(url.pathname, '/group_planner_rehearsal_validation');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  process.env.APP_DATABASE_URL = connectionString;
  process.env.APP_DATA_BACKEND = 'postgres';
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const database = getPrisma();
  const leaderGroupId = randomUUID();
  const invitedGroupId = randomUUID();
  const otherGroupId = randomUUID();
  const leaderId = randomUUID();
  const memberId = randomUUID();
  const invitedOfficerId = randomUUID();
  const otherOfficerId = randomUUID();
  const outsiderId = randomUUID();
  let allianceId: string | undefined;
  try {
    const userIds = [leaderId, memberId, invitedOfficerId, otherOfficerId, outsiderId];
    await database.public_users.createMany({ data: userIds.map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Alliance fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: leaderGroupId, slug: `alliance-${leaderGroupId}`, name: 'Alliance leader group' },
      { id: invitedGroupId, slug: `allied-${invitedGroupId}`, name: 'Invited group' },
      { id: otherGroupId, slug: `other-${otherGroupId}`, name: 'Other group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: leaderGroupId, user_id: leaderId, role: 'officer' },
      { group_id: leaderGroupId, user_id: memberId, role: 'member' },
      { group_id: invitedGroupId, user_id: invitedOfficerId, role: 'admin' },
      { group_id: otherGroupId, user_id: otherOfficerId, role: 'admin' },
    ] });

    await assert.rejects(mutateStandaloneAlliance(memberId, {
      action: 'create_alliance', group_id: leaderGroupId,
      alliance: { name: 'Unauthorized' },
    }), error => error instanceof MemberRequestError && error.status === 403);
    const created = resultRecord(await mutateStandaloneAlliance(leaderId, {
      action: 'create_alliance', group_id: leaderGroupId,
      alliance: { name: 'The Coalition', is_public: false, max_guilds: 2 },
    }));
    if (typeof created.id !== 'string') throw new Error('Alliance creation returned invalid result');
    allianceId = created.id;

    await mutateStandaloneAlliance(leaderId, {
      action: 'invite_group', group_id: leaderGroupId, alliance_id: allianceId, target_group_id: invitedGroupId,
    });
    const leaderView = await readStandaloneAlliances(leaderId, leaderGroupId);
    assert.equal(leaderView.alliances.length, 1);
    const pending = leaderView.alliances[0].members.find(member => member.group_id === invitedGroupId);
    assert.equal(pending?.status, 'pending');
    if (!pending) throw new Error('Invitation was not returned to the alliance');
    await assert.rejects(mutateStandaloneAlliance(outsiderId, {
      action: 'respond_to_invite', group_id: invitedGroupId, member_id: pending.id, accept: true,
    }), error => error instanceof MemberRequestError && error.status === 403);
    await mutateStandaloneAlliance(invitedOfficerId, {
      action: 'respond_to_invite', group_id: invitedGroupId, member_id: pending.id, accept: true,
    });
    await mutateStandaloneAlliance(leaderId, {
      action: 'update_member_permissions', group_id: leaderGroupId, member_id: pending.id,
      can_invite: true, can_create_events: false,
    });
    await assert.rejects(mutateStandaloneAlliance(invitedOfficerId, {
      action: 'invite_group', group_id: invitedGroupId, alliance_id: allianceId, target_group_id: otherGroupId,
    }), error => error instanceof MemberRequestError && error.status === 409);

    await assert.rejects(mutateStandaloneAlliance(invitedOfficerId, {
      action: 'update_alliance', group_id: invitedGroupId, alliance_id: allianceId,
      changes: { name: 'Hijacked' },
    }), error => error instanceof MemberRequestError && error.status === 403);
    const updated = resultRecord(await mutateStandaloneAlliance(leaderId, {
      action: 'update_alliance', group_id: leaderGroupId, alliance_id: allianceId,
      changes: { name: 'Coalition Updated' },
    }));
    assert.equal(updated.name, 'Coalition Updated');

    await mutateStandaloneAlliance(invitedOfficerId, {
      action: 'leave_alliance', group_id: invitedGroupId, alliance_id: allianceId,
    });
    await mutateStandaloneAlliance(leaderId, {
      action: 'invite_group', group_id: leaderGroupId, alliance_id: allianceId, target_group_id: otherGroupId,
    });
    const otherGroupView = await readStandaloneAlliances(otherOfficerId, otherGroupId);
    const otherInvitation = otherGroupView.alliances[0]?.members.find(member => member.group_id === otherGroupId);
    if (!otherInvitation) throw new Error('Second invitation was not returned to its target group');
    await mutateStandaloneAlliance(otherOfficerId, {
      action: 'respond_to_invite', group_id: otherGroupId, member_id: otherInvitation.id, accept: false,
    });
    await assert.rejects(mutateStandaloneAlliance(leaderId, {
      action: 'leave_alliance', group_id: leaderGroupId, alliance_id: allianceId,
    }), error => error instanceof MemberRequestError && error.status === 400);
    await mutateStandaloneAlliance(leaderId, {
      action: 'dissolve_alliance', group_id: leaderGroupId, alliance_id: allianceId,
    });
    allianceId = undefined;
    assert.deepEqual((await readStandaloneAlliances(leaderId, leaderGroupId)).alliances, []);
  } finally {
    if (allianceId) await database.alliances.deleteMany({ where: { id: allianceId } });
    await database.groups.deleteMany({ where: { id: { in: [leaderGroupId, invitedGroupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [leaderId, memberId, invitedOfficerId, otherOfficerId, outsiderId] } } });
  }
});
