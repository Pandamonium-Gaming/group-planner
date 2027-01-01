import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Client } from 'pg';
import { restoreBackupDatabase, validateRecoveryAdminUrl, verifyRecoveryDatabaseSettings } from '../restore-backup-database.mts';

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
