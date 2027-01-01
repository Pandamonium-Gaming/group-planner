import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from 'pg';
import { compareAdoptionEvidence, inspectAdoptionSchema } from '../check-adoption-schema.mts';

test('read-only adoption evidence detects schema drift and migration changes', {
  skip: !process.env.GP_STANDALONE_TEST_DATABASE_URL,
}, async () => {
  const connectionString = process.env.GP_STANDALONE_TEST_DATABASE_URL!;
  const url = new URL(connectionString);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
  assert.equal(url.pathname, '/group_planner_rehearsal_validation');
  assert.equal(url.search, '');
  const table = `adoption_probe_${randomUUID().replaceAll('-', '')}`;
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const baseline = await inspectAdoptionSchema(connectionString);
    const repeated = await inspectAdoptionSchema(connectionString);
    assert.ok(Object.values(compareAdoptionEvidence(baseline, repeated)).every(Boolean));
    assert.equal(compareAdoptionEvidence(baseline, {
      ...repeated, migrations: { ...repeated.migrations, 'changed-migration': 'different' },
    }).migrationFilesMatch, false);
    await client.query(`CREATE TABLE public."${table}" (id integer PRIMARY KEY)`);
    const changed = await inspectAdoptionSchema(connectionString);
    assert.equal(compareAdoptionEvidence(baseline, changed).schemaMatches, false);
  } finally {
    await client.query(`DROP TABLE IF EXISTS public."${table}"`);
    await client.end();
  }
});
