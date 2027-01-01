import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Client } from 'pg';

const connectionString = process.env.GP_MIGRATION_TEST_DATABASE_URL;
const migrationName = '029_atomic_group_creation.sql';

test('wraps and registers the atomic group creation migration', async () => {
  const migration = await readFile(new URL(`../../supabase/migrations/${migrationName}`, import.meta.url), 'utf8');
  assert.match(migration, /^BEGIN;\s/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(migration, new RegExp(`INSERT INTO public\\.migration_history\\s*\\(filename\\)[\\s\\S]*?'${migrationName}'`));
  const migrations = JSON.parse(await readFile(new URL('../../src/migration_files.json', import.meta.url), 'utf8'));
  assert.ok(migrations.includes(migrationName), 'src/migration_files.json must include the migration');
});

test('grants the atomic creator function only to service_role and rolls back failed memberships', {
  skip: !connectionString,
}, async () => {
  if (!connectionString) throw new Error('Disposable migration test database is required');
  const databaseUrl = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(databaseUrl.hostname), 'Migration tests must use loopback PostgreSQL');
  assert.equal(databaseUrl.pathname, '/group_planner_rehearsal_validation');
  assert.equal(databaseUrl.search, '');
  assert.equal(databaseUrl.hash, '');

  const client = new Client({ connectionString, connectionTimeoutMillis: 15000, statement_timeout: 15000 });
  const schema = `atomic_group_test_${randomUUID().replaceAll('-', '')}`;
  const rolePrefix = `agt_${randomUUID().replaceAll('-', '')}`;
  const serviceRole = `${rolePrefix}_service`;
  const anonRole = `${rolePrefix}_anon`;
  const authenticatedRole = `${rolePrefix}_authenticated`;
  const t = (name: string) => `"${schema}"."${name}"`;
  const functionName = t('create_group_with_creator');
  const functionSignature = `${functionName}(uuid,text,text)`;
  let transactionOpen = false;

  await client.connect();
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(`
      CREATE ROLE "${serviceRole}" NOLOGIN;
      CREATE ROLE "${anonRole}" NOLOGIN;
      CREATE ROLE "${authenticatedRole}" NOLOGIN;
    `);
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`
      CREATE TABLE ${t('migration_history')} (filename text PRIMARY KEY);
      CREATE TABLE ${t('users')} (id uuid PRIMARY KEY);
      CREATE TABLE ${t('groups')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slug varchar(50) UNIQUE NOT NULL,
        name varchar(100) NOT NULL,
        created_at timestamptz DEFAULT now(),
        created_by uuid REFERENCES ${t('users')}(id) ON DELETE SET NULL,
        group_icon_url text
      );
      CREATE TABLE ${t('group_members')} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        group_id uuid REFERENCES ${t('groups')}(id) ON DELETE CASCADE,
        user_id uuid REFERENCES ${t('users')}(id) ON DELETE CASCADE,
        role varchar(20) NOT NULL DEFAULT 'pending'
          CHECK (role IN ('admin', 'officer', 'member', 'trial', 'pending')),
        is_creator boolean DEFAULT false,
        applied_at timestamptz DEFAULT now(),
        approved_at timestamptz,
        approved_by uuid REFERENCES ${t('users')}(id),
        UNIQUE(group_id, user_id)
      );
      GRANT USAGE ON SCHEMA "${schema}" TO "${serviceRole}", "${anonRole}", "${authenticatedRole}";
    `);

    const source = await readFile(new URL(`../../supabase/migrations/${migrationName}`, import.meta.url), 'utf8');
    assert.match(source, /^BEGIN;\s/);
    assert.match(source, /COMMIT;\s*$/);
    const sql = source
      .replace(/^BEGIN;\s*/, '')
      .replace(/COMMIT;\s*$/, '')
      .replaceAll('public.', `"${schema}".`)
      .replaceAll('service_role', `"${serviceRole}"`)
      .replaceAll('anon', `"${anonRole}"`)
      .replaceAll('authenticated', `"${authenticatedRole}"`);
    await client.query(sql);

    const { rows: [grants] } = await client.query(`
      SELECT has_function_privilege($1::name, $4, 'EXECUTE') AS service_role,
        has_function_privilege($2::name, $4, 'EXECUTE') AS anon,
        has_function_privilege($3::name, $4, 'EXECUTE') AS authenticated,
        EXISTS (
          SELECT 1
          FROM pg_proc p
          CROSS JOIN LATERAL aclexplode(p.proacl) acl
          WHERE p.oid = $4::regprocedure
            AND acl.grantee = 0
            AND acl.privilege_type = 'EXECUTE'
        ) AS public_execute
    `, [serviceRole, anonRole, authenticatedRole, functionSignature]);
    assert.deepEqual(grants, { service_role: true, anon: false, authenticated: false, public_execute: false });
    const { rows: [functionProperties] } = await client.query(
      'SELECT prosecdef, proconfig FROM pg_proc WHERE oid = $1::regprocedure',
      [functionSignature],
    );
    assert.equal(functionProperties.prosecdef, true);
    assert.deepEqual(functionProperties.proconfig, ['search_path=""']);

    const userId = randomUUID();
    const slug = `atomic-${randomUUID()}`;
    await client.query(`INSERT INTO ${t('users')}(id) VALUES ($1)`, [userId]);
    await client.query(`SET ROLE "${serviceRole}"`);
    const { rows: [created] } = await client.query(
      `SELECT ${functionName}($1, $2, $3) AS group_record`,
      [userId, slug, 'Atomic group'],
    );
    await client.query('RESET ROLE');

    assert.equal(typeof created.group_record.id, 'string');
    assert.equal(created.group_record.slug, slug);
    assert.equal(created.group_record.name, 'Atomic group');
    assert.equal(created.group_record.group_icon_url, null);
    const groupId = created.group_record.id as string;
    assert.deepEqual((await client.query(
      `SELECT created_by, group_icon_url FROM ${t('groups')} WHERE id = $1`,
      [groupId],
    )).rows, [{ created_by: userId, group_icon_url: null }]);
    assert.deepEqual((await client.query(
      `SELECT user_id, role, is_creator, approved_by, approved_at IS NOT NULL AS approved FROM ${t('group_members')} WHERE group_id = $1`,
      [groupId],
    )).rows, [{ user_id: userId, role: 'admin', is_creator: true, approved_by: userId, approved: true }]);

    const failedUserId = randomUUID();
    const failedSlug = `rollback-${randomUUID()}`;
    await client.query(`INSERT INTO ${t('users')}(id) VALUES ($1)`, [failedUserId]);
    await client.query(`
      CREATE FUNCTION ${t('reject_creator_membership')}() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.user_id = '${failedUserId}'::uuid THEN
          RAISE EXCEPTION 'forced creator membership failure';
        END IF;
        RETURN NEW;
      END
      $$;
      CREATE TRIGGER reject_creator_membership
        BEFORE INSERT ON ${t('group_members')}
        FOR EACH ROW EXECUTE FUNCTION ${t('reject_creator_membership')}();
    `);

    await client.query('SAVEPOINT membership_failure');
    await client.query(`SET ROLE "${serviceRole}"`);
    await assert.rejects(
      client.query(`SELECT ${functionName}($1, $2, $3)`, [failedUserId, failedSlug, 'Must roll back']),
      /forced creator membership failure/,
    );
    await client.query('ROLLBACK TO SAVEPOINT membership_failure');

    assert.equal((await client.query(`SELECT count(*) FROM ${t('groups')} WHERE slug = $1`, [failedSlug])).rows[0].count, '0');
    assert.equal((await client.query(`SELECT count(*) FROM ${t('group_members')} WHERE user_id = $1`, [failedUserId])).rows[0].count, '0');
    assert.equal((await client.query(
      `SELECT count(*) FROM ${t('migration_history')} WHERE filename = $1`,
      [migrationName],
    )).rows[0].count, '1');
  } finally {
    const cleanupErrors: Error[] = [];
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (error) {
        cleanupErrors.push(new Error('Failed to roll back the atomic group migration test transaction', { cause: error }));
      }
    }
    try {
      await client.end();
    } catch (error) {
      cleanupErrors.push(new Error('Failed to close the atomic group migration test connection', { cause: error }));
    }
    if (cleanupErrors.length) {
      throw new AggregateError(cleanupErrors, 'Atomic group migration test cleanup failed');
    }
  }
});
