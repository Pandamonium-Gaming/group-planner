import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Client } from 'pg';
import type { DatabaseMetadata } from '../backup-manifest.mts';
import { parseRecoverySettingList, restoreBackupDatabase, validateRecoveryAdminUrl, verifyRecoveryDatabaseSettings } from '../restore-backup-database.mts';

test('database recovery parses PostgreSQL list-valued settings without losing quoted elements', () => {
  assert.deepEqual(parseRecoverySettingList(''), []);
  assert.deepEqual(parseRecoverySettingList(' \t'), []);
  assert.deepEqual(parseRecoverySettingList('public, extensions'), ['public', 'extensions']);
  assert.deepEqual(parseRecoverySettingList('"$user", "comma,name", "quote""name", "", path\\name'),
    ['$user', 'comma,name', 'quote"name', '', 'path\\name']);
  assert.deepEqual(parseRecoverySettingList('"long name that exceeds sixty three bytes xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"'),
    ['long name that exceeds sixty three bytes xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx']);
  for (const invalid of ['a,', ',a', '"unterminated', '"a" b', 'a,,b']) {
    assert.throws(() => parseRecoverySettingList(invalid), /Invalid source database setting list/);
  }
});

test('isolated database recovery restores database and role list settings', {
  skip: !process.env.GP_METADATA_RESTORE_TEST_ADMIN_URL,
}, async () => {
  const url = validateRecoveryAdminUrl(process.env.GP_METADATA_RESTORE_TEST_ADMIN_URL!);
  const connection = {
    host: url.hostname, port: Number(url.port || '5432'),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), ssl: false,
  };
  const client = new Client({ ...connection, database: 'postgres' });
  const directory = await mkdtemp(join(tmpdir(), 'database-recovery-lists-'));
  let sourceCreated = false;
  let restored = false;
  let connected = false;
  const rolesCreated: string[] = [];
  try {
    await client.connect();
    connected = true;
    const state = await client.query<{ databases: number; roles: number }>(`
      SELECT (SELECT count(*)::int FROM pg_database
        WHERE datname NOT IN ('postgres', 'template0', 'template1')) AS databases,
        (SELECT count(*)::int FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> current_user) AS roles
    `);
    assert.deepEqual(state.rows[0], { databases: 0, roles: 0 }, 'fixture requires a fresh disposable cluster');
    await client.query('CREATE ROLE fixture_owner');
    rolesCreated.push('fixture_owner');
    await client.query("CREATE ROLE fixture_app LOGIN PASSWORD 'synthetic-only'");
    rolesCreated.push('fixture_app');
    await client.query('CREATE DATABASE gp_metadata_source OWNER fixture_owner');
    sourceCreated = true;
    await client.query('ALTER DATABASE gp_metadata_source SET search_path TO public, extensions');
    await client.query('ALTER DATABASE gp_metadata_source SET temp_tablespaces FROM CURRENT');
    await client.query('BEGIN');
    try {
      await client.query("SELECT set_config('temp_tablespaces', '  ', true)");
      await client.query('ALTER ROLE fixture_app IN DATABASE gp_metadata_source SET temp_tablespaces FROM CURRENT');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    await client.query("ALTER DATABASE gp_metadata_source SET application_name TO 'scalar, ''quoted'''");
    await client.query(`ALTER ROLE fixture_app IN DATABASE gp_metadata_source SET search_path
      TO '$user', 'Mixed Case', 'comma,schema', 'quote"name', 'x''; select 1; --',
      'long name that exceeds sixty three bytes xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', 'back\\slash', ''`);
    await client.query("ALTER ROLE fixture_app IN DATABASE gp_metadata_source SET application_name TO 'role, scalar'");
    const metadata = (await client.query<DatabaseMetadata>(`
      SELECT d.datname AS name, pg_get_userbyid(d.datdba) AS owner, d.datacl::text AS acl,
        (SELECT json_agg(json_build_object(
          'grantee', CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END,
          'grantor', pg_get_userbyid(a.grantor), 'privilege', a.privilege_type, 'grantable', a.is_grantable
        )) FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a) AS "aclEntries",
        (SELECT json_agg(json_build_object(
          'role', CASE WHEN s.setrole = 0 THEN NULL ELSE pg_get_userbyid(s.setrole) END, 'values', s.setconfig
        )) FROM pg_db_role_setting s WHERE s.setdatabase = d.oid) AS settings
      FROM pg_database d WHERE d.datname = 'gp_metadata_source'
    `)).rows[0];
    assert.ok(metadata.settings.find(entry => entry.role === null)?.values.includes('temp_tablespaces='));
    assert.ok(metadata.settings.find(entry => entry.role === 'fixture_app')?.values.includes('temp_tablespaces=  '));
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^PG/i.test(key)) delete env[key];
    Object.assign(env, {
      PGHOST: connection.host, PGPORT: String(connection.port), PGUSER: connection.user,
      PGPASSWORD: connection.password, PGDATABASE: 'gp_metadata_source', PGSSLMODE: 'disable',
    });
    const dump = spawnSync('pg_dump', ['--format=custom', '--file', join(directory, 'database.dump')], {
      env, encoding: 'utf8', windowsHide: true,
    });
    if (dump.error) throw dump.error;
    assert.equal(dump.status, 0, dump.stderr);
    await writeFile(join(directory, 'globals.sql'),
      "CREATE ROLE fixture_owner;\nCREATE ROLE fixture_app LOGIN PASSWORD 'synthetic-only';\n");
    await writeFile(join(directory, 'icons.json'), '{}');
    const files = await Promise.all(['globals.sql', 'database.dump', 'icons.json'].map(async name => {
      const content = await readFile(join(directory, name));
      return { name, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') };
    }));
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, completedAt: new Date().toISOString(), files, databaseMetadata: metadata,
    }));
    await client.query('DROP DATABASE gp_metadata_source');
    sourceCreated = false;
    for (const role of rolesCreated.splice(0).reverse()) await client.query(`DROP ROLE ${role}`);

    await restoreBackupDatabase(directory, url.href, undefined, true);
    restored = true;
    await verifyRecoveryDatabaseSettings(client, metadata.settings);
    const roleClient = new Client({
      ...connection, database: 'group_planner_recovery', user: 'fixture_app', password: 'synthetic-only',
    });
    await roleClient.connect();
    try {
      const setting = await roleClient.query<{ search_path: string }>('SHOW search_path');
      const sourceSearchPath = metadata.settings.find(entry => entry.role === 'fixture_app')?.values
        .find(value => value.startsWith('search_path='));
      assert.ok(sourceSearchPath);
      assert.equal(setting.rows[0].search_path, sourceSearchPath.slice('search_path='.length));
    } finally {
      await roleClient.end();
    }
  } finally {
    try {
      if (connected) {
        if (sourceCreated) await client.query('DROP DATABASE gp_metadata_source');
        if (restored) {
          await client.query('DROP DATABASE group_planner_recovery');
          await client.query('DROP ROLE fixture_app, fixture_owner');
        }
        for (const role of rolesCreated.reverse()) await client.query(`DROP ROLE ${role}`);
      }
    } finally {
      await client.end();
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test('database recovery rejects unsafe administrator URLs without disclosing credentials', () => {
  const user = `gp_recovery_${'a'.repeat(32)}`;
  for (const value of [
    `postgresql://${user}:synthetic-secret@192.0.2.1:5432/postgres`,
    `postgresql://${user}:synthetic-secret@127.0.0.1:0/postgres`,
    `postgresql://${user}:synthetic-secret@127.0.0.1:5432/group_planner_recovery`,
    'postgresql://postgres:synthetic-secret@127.0.0.1:5432/postgres',
    `postgresql://${user}:synthetic-secret@127.0.0.1:5432/postgres?sslmode=disable`,
    'invalid-synthetic-secret',
  ]) {
    assert.throws(() => validateRecoveryAdminUrl(value), error => {
      assert.doesNotMatch(String(error), /synthetic-secret/);
      return true;
    });
  }
});

test('database recovery validates backup files before connecting to PostgreSQL', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'database-recovery-invalid-'));
  let connections = 0;
  const server = createServer(socket => { connections++; socket.destroy(); });
  try {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const adminUrl = `postgresql://gp_recovery_${'a'.repeat(32)}:synthetic@127.0.0.1:${address.port}/postgres`;
    await assert.rejects(restoreBackupDatabase(directory, adminUrl));
    assert.equal(connections, 0);
  } finally {
    if (server.listening) await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('metadata replay rejects missing or unsupported ACL grantors before restoration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'database-recovery-metadata-'));
  const url = `postgresql://gp_recovery_${'a'.repeat(32)}:synthetic@127.0.0.1:1/postgres`;
  const contents: Record<string, string> = { 'globals.sql': 'roles', 'database.dump': 'dump', 'icons.json': '{}' };
  const files = Object.entries(contents).map(([name, content]) => ({
    name, bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'),
  }));
  try {
    for (const [name, content] of Object.entries(contents)) await writeFile(join(directory, name), content);
    const manifest = { format: 2, completedAt: new Date().toISOString(), files };
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
    await assert.rejects(restoreBackupDatabase(directory, url, undefined, true), /has no metadata/);
    const metadata = { name: 'fixture', owner: 'fixture_owner', acl: null, settings: [] };
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({ ...manifest, databaseMetadata: metadata }));
    await assert.rejects(restoreBackupDatabase(directory, url, undefined, true), /has no database ACL entries/);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      ...manifest, databaseMetadata: { ...metadata, aclEntries: [
        { grantor: 'fixture_delegated', grantee: 'fixture_app', privilege: 'CONNECT', grantable: false },
      ] },
    }));
    await assert.rejects(restoreBackupDatabase(directory, url, undefined, true), /non-owner ACL grantors/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('database recovery rejects the wrong backup format and corrupted artifacts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'database-recovery-format-'));
  const url = `postgresql://gp_recovery_${'a'.repeat(32)}:synthetic@127.0.0.1:1/postgres`;
  const entry = (name: string) => ({
    name, bytes: 7, sha256: createHash('sha256').update('fixture').digest('hex'),
  });
  try {
    for (const name of ['globals.sql', 'database.dump', 'garage.tar', 'icons.json']) {
      await writeFile(join(directory, name), 'fixture');
    }
    const manifest = { format: 1, completedAt: new Date().toISOString(),
      files: ['globals.sql', 'database.dump', 'garage.tar'].map(entry) };
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
    await assert.rejects(restoreBackupDatabase(directory, url), /requires a logical backup/);
    manifest.format = 2;
    manifest.files = ['globals.sql', 'database.dump', 'icons.json'].map(entry);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(join(directory, 'globals.sql'), 'changed');
    await assert.rejects(restoreBackupDatabase(directory, url), /integrity check failed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('bootstrap adjustment rejects unsafe names and missing or duplicate role creation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'database-recovery-bootstrap-'));
  const url = `postgresql://gp_recovery_${'a'.repeat(32)}:synthetic@127.0.0.1:1/postgres`;
  try {
    await assert.rejects(restoreBackupDatabase(directory, url, 'gp_source;DROP ROLE x'), /Invalid source bootstrap role/);
    for (const globals of ['CREATE ROLE another_role;\n', 'CREATE ROLE gp_source;\nCREATE ROLE gp_source;\n']) {
      const contents: Record<string, string> = { 'globals.sql': globals, 'database.dump': 'dump', 'icons.json': '{}' };
      for (const [name, content] of Object.entries(contents)) await writeFile(join(directory, name), content);
      await writeFile(join(directory, 'manifest.json'), JSON.stringify({
        format: 2, completedAt: new Date().toISOString(),
        files: Object.entries(contents).map(([name, content]) => ({
          name, bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'),
        })),
      }));
      await assert.rejects(restoreBackupDatabase(directory, url, 'gp_source'),
        /exactly one matching bootstrap role creation/);
    }
    const invalid = Buffer.from([0xff]);
    await writeFile(join(directory, 'globals.sql'), invalid);
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      format: 2, completedAt: new Date().toISOString(),
      files: [
        { name: 'globals.sql', bytes: invalid.length, sha256: createHash('sha256').update(invalid).digest('hex') },
        ...Object.entries({ 'database.dump': 'dump', 'icons.json': '{}' }).map(([name, content]) => ({
          name, bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'),
        })),
      ],
    }));
    await assert.rejects(restoreBackupDatabase(directory, url, 'gp_source'), /valid UTF-8/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('database recovery requires explicit isolation confirmation', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts', 'restore-recovered-database.mts')], {
    env: { ...process.env, GP_RECOVERY_CONFIRM_ISOLATED: '' }, encoding: 'utf8', windowsHide: true,
  });
  if (result.error) throw result.error;
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /explicitly confirmed isolated destination/);
});

test('restored database permits connections without granting public privileges', {
  skip: !process.env.GP_RECOVERY_VERIFY_ADMIN_URL,
}, async () => {
  const url = validateRecoveryAdminUrl(process.env.GP_RECOVERY_VERIFY_ADMIN_URL!);
  const client = new Client({
    host: url.hostname, port: Number(url.port || '5432'), database: 'postgres',
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), ssl: false,
  });
  await client.connect();
  try {
    const result = await client.query<{ datallowconn: boolean; public_privileges: number }>(`
      SELECT d.datallowconn, count(a.privilege_type)::int AS public_privileges
      FROM pg_database d
      LEFT JOIN LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a ON a.grantee = 0
      WHERE d.datname = 'group_planner_recovery'
      GROUP BY d.datallowconn
    `);
    assert.deepEqual(result.rows, [{ datallowconn: true, public_privileges: 0 }]);
  } finally {
    await client.end();
  }
});

test('restored database metadata matches the synthetic reviewed source', {
  skip: !process.env.GP_RECOVERY_VERIFY_ADMIN_URL,
}, async () => {
  const url = validateRecoveryAdminUrl(process.env.GP_RECOVERY_VERIFY_ADMIN_URL!);
  const client = new Client({
    host: url.hostname, port: Number(url.port || '5432'), database: 'postgres',
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), ssl: false,
  });

  await client.connect();
  try {
    const result = await client.query<{
      owner: string; app_connect: boolean; public_connect: boolean;
      database_settings: string[] | null; role_database_settings: string[] | null;
    }>(`
      SELECT pg_get_userbyid(d.datdba) AS owner,
        has_database_privilege('fixture_app', d.oid, 'CONNECT') AS app_connect,
        EXISTS (SELECT 1 FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a
          WHERE a.grantee = 0 AND a.privilege_type = 'CONNECT') AS public_connect,
        (SELECT array_agg(x ORDER BY x) FROM pg_db_role_setting s,
          LATERAL unnest(s.setconfig) x WHERE s.setdatabase = d.oid AND s.setrole = 0) AS database_settings,
        (SELECT array_agg(x ORDER BY x) FROM pg_db_role_setting s
          JOIN pg_roles r ON r.oid = s.setrole CROSS JOIN LATERAL unnest(s.setconfig) x
          WHERE s.setdatabase = d.oid AND r.rolname = 'fixture_app') AS role_database_settings
      FROM pg_database d WHERE d.datname = 'group_planner_recovery'
    `);
    assert.deepEqual(result.rows, [{
      owner: 'fixture_owner', app_connect: true, public_connect: false,
      database_settings: ['statement_timeout=15s'], role_database_settings: ['lock_timeout=3s'],
    }]);
  } finally {
    await client.end();
  }
});

test('database settings verification rejects additional database and role settings', {
  skip: !process.env.GP_RECOVERY_VERIFY_ADMIN_URL,
}, async () => {
  const url = validateRecoveryAdminUrl(process.env.GP_RECOVERY_VERIFY_ADMIN_URL!);
  const client = new Client({
    host: url.hostname, port: Number(url.port || '5432'), database: 'postgres',
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), ssl: false,
  });
  const expected = [
    { role: null, values: ['statement_timeout=15s'] },
    { role: 'fixture_app', values: ['lock_timeout=3s'] },
  ];
  await client.connect();
  try {
    await verifyRecoveryDatabaseSettings(client, expected);
    await client.query("ALTER ROLE fixture_owner IN DATABASE group_planner_recovery SET lock_timeout = '4s'");
    try {
      await assert.rejects(verifyRecoveryDatabaseSettings(client, expected), /did not restore.*settings/);
    } finally {
      await client.query('ALTER ROLE fixture_owner IN DATABASE group_planner_recovery RESET lock_timeout');
    }
    await client.query("ALTER DATABASE group_planner_recovery SET lock_timeout = '5s'");
    try {
      await assert.rejects(verifyRecoveryDatabaseSettings(client, expected), /did not restore.*settings/);
    } finally {
      await client.query('ALTER DATABASE group_planner_recovery RESET lock_timeout');
    }
    await verifyRecoveryDatabaseSettings(client, expected);
  } finally {
    await client.end();
  }
});
