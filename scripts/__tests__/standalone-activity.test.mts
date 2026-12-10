import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getPrisma } from '../../src/server/data/prisma.ts';
import {
  acknowledgeStandaloneInactivityAlert,
  logStandaloneActivity,
  readStandaloneActivity,
} from '../../src/server/groups/activity-service.ts';
import { MemberRequestError } from '../../src/server/groups/member-request.ts';

const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL;
test('standalone activity enforces membership, officer visibility and signed ownership', { skip: !connectionString }, async () => {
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
  const groupId = randomUUID();
  const otherGroupId = randomUUID();
  const officerId = randomUUID();
  const memberId = randomUUID();
  const trialId = randomUUID();
  const officerCharacterId = randomUUID();
  const memberCharacterId = randomUUID();
  const alertId = randomUUID();
  const otherGroupAlertId = randomUUID();
  try {
    await database.public_users.createMany({ data: [officerId, memberId, trialId].map((id, index) => ({
      id, discord_id: randomUUID().replace(/\D/g, '').padEnd(20, String(index + 1)).slice(0, 20),
      display_name: `Activity fixture ${index}`,
    })) });
    await database.groups.createMany({ data: [
      { id: groupId, slug: `activity-${groupId}`, name: 'Activity test group' },
      { id: otherGroupId, slug: `other-${otherGroupId}`, name: 'Other activity group' },
    ] });
    await database.group_members.createMany({ data: [
      { group_id: groupId, user_id: officerId, role: 'officer' },
      { group_id: groupId, user_id: memberId, role: 'member' },
      { group_id: groupId, user_id: trialId, role: 'trial' },
    ] });
    await database.members.createMany({ data: [
      { id: officerCharacterId, group_id: groupId, user_id: officerId, name: 'Officer character', game_slug: 'aoc' },
      { id: memberCharacterId, group_id: groupId, user_id: memberId, name: 'Member character', game_slug: 'aoc' },
    ] });
    await database.member_activity_summary.createMany({ data: [
      { group_id: groupId, user_id: officerId, total_activities_30d: 10, is_inactive: false },
      { group_id: groupId, user_id: memberId, total_activities_30d: 2, is_inactive: true },
    ] });
    await database.inactivity_alerts.createMany({ data: [
      { id: alertId, group_id: groupId, user_id: memberId, days_inactive: 40, alert_level: 'warning' },
      { id: otherGroupAlertId, group_id: otherGroupId, user_id: memberId, days_inactive: 60, alert_level: 'critical' },
    ] });

    const officerData = await readStandaloneActivity(officerId, groupId);
    assert.equal(officerData.summaries.length, 2);
    assert.equal(officerData.alerts.length, 1);
    assert.equal(officerData.alerts[0].user?.display_name, 'Activity fixture 1');
    const memberData = await readStandaloneActivity(memberId, groupId);
    assert.equal(memberData.summaries.length, 1);
    assert.equal(memberData.summaries[0].user_id, memberId);
    assert.equal(memberData.alerts.length, 0);
    await assert.rejects(readStandaloneActivity(trialId, randomUUID()), error =>
      error instanceof MemberRequestError && error.status === 403);

    const logged = await logStandaloneActivity(memberId, {
      group_id: groupId, user_id: officerId, activity_type: 'character_update',
      character_id: memberCharacterId, description: 'Updated my character',
    });
    assert.equal(logged.user_id, memberId);
    await assert.rejects(logStandaloneActivity(memberId, {
      group_id: groupId, activity_type: 'character_update', character_id: officerCharacterId,
    }), error => error instanceof MemberRequestError && error.status === 404);
    await assert.rejects(logStandaloneActivity(memberId, {
      group_id: groupId, activity_type: 'not-an-activity',
    }), error => error instanceof MemberRequestError && error.status === 400);

    await assert.rejects(acknowledgeStandaloneInactivityAlert(memberId, groupId, alertId), error =>
      error instanceof MemberRequestError && error.status === 403);
    await assert.rejects(acknowledgeStandaloneInactivityAlert(officerId, groupId, otherGroupAlertId), error =>
      error instanceof MemberRequestError && error.status === 404);
    const acknowledged = await acknowledgeStandaloneInactivityAlert(officerId, groupId, alertId);
    assert.equal(acknowledged.acknowledged_by, officerId);
    assert.equal(acknowledged.is_acknowledged, true);
  } finally {
    await database.groups.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await database.public_users.deleteMany({ where: { id: { in: [officerId, memberId, trialId] } } });
  }
});
