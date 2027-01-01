import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCutoverGate, type CutoverEvidence } from '../check-cutover-gate.mts';

const evidence: CutoverEvidence = {
  createdAt: '2027-01-01T05:00:00.000Z',
  coordinatedWriteFreeze: true,
  tableCount: 59,
  icons: 1,
  archiveSha256: 'a'.repeat(64),
};

test('cutover gate rejects missing freeze and destination approvals', () => {
  const missing = evaluateCutoverGate({}, evidence);
  assert.ok(missing.includes('source writes frozen'));
  assert.ok(missing.includes('destination rehearsal'));
  assert.ok(missing.includes('coordinated source write freeze') === false);
});

test('cutover gate rejects a snapshot without a coordinated write freeze', () => {
  const env = {
    GP_SOURCE_WRITES_FROZEN: '1', GP_CUTOVER_APPROVED: '1',
    GP_DESTINATION_REHEARSAL_PASSED: '1', GP_R2_RECOVERY_PASSED: '1',
    GP_REAL_OAUTH_PASSED: '1', GP_REAL_DISCORD_TEST_APPROVED: '1',
    GP_CUTOVER_WINDOW: '2027-01-02 01:00 UTC',
    GP_CUTOVER_ROLLBACK_TARGET: 'approved RPO',
    GP_R2_ACCOUNT_ID: 'b'.repeat(32), GP_R2_BUCKET: 'group-planner-backups',
    GP_DISCORD_ALERT_URL: 'https://discord.com/api/webhooks/123/abc_-',
  };
  assert.deepEqual(evaluateCutoverGate(env, evidence),
    ['independent verification of snapshot, destination and recovery evidence']);
  assert.ok(evaluateCutoverGate(env, { ...evidence, coordinatedWriteFreeze: false })
    .includes('coordinated source write freeze'));
});
