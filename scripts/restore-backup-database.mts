import { spawnSync } from 'node:child_process';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Client } from 'pg';
import { readBackupManifest, verifyBackupFiles, type DatabaseMetadata } from './backup-manifest.mts';

// Keep aligned with PostgreSQL 17 pg_dump's variable_is_guc_list_quote().
const listQuotedSettings = new Set([
  'local_preload_libraries', 'output_plugin_libraries', 'search_path', 'session_preload_libraries',
  'shared_preload_libraries', 'temp_tablespaces', 'unix_socket_directories',
]);

export function parseRecoverySettingList(value: string) {
  if (/^[ \t\n\r\f\v]*$/.test(value)) return [];
  const items: string[] = [];
  let remaining = value;
  while (remaining.length) {
    const match = /^[ \t\n\r\f\v]*(?:"((?:[^"]|"")*)"|(?!")([^, \t\n\r\f\v]+))[ \t\n\r\f\v]*(,|$)/.exec(remaining);
    if (!match) throw new Error('Invalid source database setting list');
    items.push(match[1] !== undefined ? match[1].replaceAll('""', '"') : match[2]);
    remaining = remaining.slice(match[0].length);
    if (match[3] === ',' && !remaining.length) throw new Error('Invalid source database setting list');
  }
  return items;
}

export function validateRecoveryAdminUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid recovery administrator connection');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['localhost', '127.0.0.1'].includes(url.hostname)
    || !/^gp_recovery_[a-f0-9]{32}$/.test(decodeURIComponent(url.username))
    || url.port === '0'
    || !url.password || url.pathname !== '/postgres' || url.search || url.hash) {
    throw new Error('Recovery requires a local postgres database and a dedicated recovery administrator');
  }
  return url;
}

export async function verifyRecoveryDatabaseSettings(client: Client, settings: DatabaseMetadata['settings']) {
  const result = await client.query<{ role: string | null; value: string }>(`
    SELECT CASE WHEN s.setrole = 0 THEN NULL ELSE pg_get_userbyid(s.setrole) END AS role, x AS value
    FROM pg_db_role_setting s
    CROSS JOIN LATERAL unnest(s.setconfig) x
    WHERE s.setdatabase = (SELECT oid FROM pg_database WHERE datname = 'group_planner_recovery')
  `);
  const actual = result.rows.map(setting => JSON.stringify([setting.role, setting.value])).sort();
  const expected = settings.flatMap(setting =>
    setting.values.map(value => JSON.stringify([setting.role, value]))).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error('Database metadata replay did not restore the source database settings');
  }
}

export async function restoreBackupDatabase(directory: string, adminUrl: string, bootstrapRole?: string,
  restoreMetadata = false) {
  const database = validateRecoveryAdminUrl(adminUrl);
  if (bootstrapRole !== undefined && (!/^[a-z_][a-z0-9_]{0,62}$/.test(bootstrapRole)
    || bootstrapRole.startsWith('pg_') || bootstrapRole === decodeURIComponent(database.username))) {
    throw new Error('Invalid source bootstrap role');
  }
  const { manifest } = await readBackupManifest(directory);
  if (manifest.format !== 2) throw new Error('Database recovery requires a logical backup');
  await verifyBackupFiles(directory, manifest);
  if (restoreMetadata) {
    const metadata = manifest.databaseMetadata;
    if (!metadata) throw new Error('Cannot restore database metadata: backup manifest has no metadata');
    if (!metadata.aclEntries) throw new Error('Cannot restore database metadata: backup has no database ACL entries');
    if (metadata.aclEntries.some(entry => entry.grantor !== metadata.owner)) {
      throw new Error('Cannot restore database metadata: non-owner ACL grantors require separate review');
    }
  }
  let adjustedGlobals: string | undefined;
  if (bootstrapRole) {
    const globalsPath = join(directory, 'globals.sql');
    if ((await lstat(globalsPath)).size > 64 * 1024 * 1024) {
      throw new Error('Global role backup exceeds the 64 MiB bootstrap adjustment limit');
    }
    const bytes = await readFile(globalsPath);
    let globals: string;
    try {
      globals = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (error) {
      throw new Error('Global role backup must be valid UTF-8 for bootstrap adjustment', { cause: error });
    }
    const createRole = new RegExp(`^CREATE ROLE (?:"${bootstrapRole}"|${bootstrapRole});\\r?$`, 'gm');
    if (!createRole.exec(globals) || createRole.exec(globals)) {
      throw new Error('Global role backup must contain exactly one matching bootstrap role creation');
    }
    adjustedGlobals = globals.replace(createRole, '');
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(PG|AWS_|RESTIC_|S3_|RECOVERY_|GP_BACKUP_)/i.test(key)
      || ['APP_DATABASE_URL', 'AUTH_DATABASE_URL', 'DATABASE_URL'].includes(key)) delete env[key];
  }
  Object.assign(env, {
    PGHOST: database.hostname, PGPORT: database.port || '5432',
    PGUSER: decodeURIComponent(database.username), PGPASSWORD: decodeURIComponent(database.password),
    PGDATABASE: 'postgres', PGSSLMODE: 'disable',
  });
  function command(program: string, args: string[], label: string) {
    const result = spawnSync(program, args, {
      env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) throw new Error(`${label} failed`, { cause: result.error });
    if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status})`);
  }
  command('pg_restore', ['--list', join(directory, 'database.dump')], 'Backup archive validation');
  const client = new Client({
    host: database.hostname, port: Number(database.port || '5432'), database: 'postgres',
    user: decodeURIComponent(database.username), password: decodeURIComponent(database.password),
    ssl: false, sslnegotiation: 'postgres', options: '-c search_path=pg_catalog',
  });
  await client.connect();
  try {
    const result = await client.query<{
      superuser: boolean; standby: boolean; other_databases: number; other_roles: number;
      other_schemas: number; public_objects: number; extra_extensions: number; bootstrap_ok: boolean;
    }>(`
      SELECT
        (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
        pg_is_in_recovery() AS standby,
        (SELECT count(*)::int FROM pg_database WHERE datname NOT IN ('postgres', 'template0', 'template1')) AS other_databases,
        (SELECT count(*)::int FROM pg_roles
          WHERE rolname !~ '^pg_' AND rolname <> current_user AND rolname <> COALESCE($1, '')) AS other_roles,
        ($1::text IS NULL OR EXISTS (SELECT 1 FROM pg_roles
          WHERE oid = 10 AND rolname = $1 AND rolsuper)) AS bootstrap_ok,
        (SELECT count(*)::int FROM pg_namespace
          WHERE nspname NOT IN ('public', 'information_schema') AND nspname !~ '^pg_') AS other_schemas,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public')
          + (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public')
          AS public_objects,
        (SELECT count(*)::int FROM pg_extension WHERE extname <> 'plpgsql') AS extra_extensions
    `, [bootstrapRole ?? null]);
    const state = result.rows[0];
    if (!state?.superuser || !state.bootstrap_ok || state.standby || state.other_databases !== 0 || state.other_roles !== 0
      || state.other_schemas !== 0 || state.public_objects !== 0 || state.extra_extensions !== 0) {
      throw new Error('Recovery requires a fresh, writable PostgreSQL cluster with no other user roles or databases');
    }
    if (adjustedGlobals === undefined) {
      command('psql', ['--no-psqlrc', '--single-transaction', '--set', 'ON_ERROR_STOP=1',
        '--file', join(directory, 'globals.sql')], 'Global role restoration');
    } else {
      const temporary = await mkdtemp(join(dirname(directory), '.recovery-globals-'));
      try {
        const path = join(temporary, 'globals.sql');
        await writeFile(path, adjustedGlobals, { flag: 'wx', mode: 0o600 });
        command('psql', ['--no-psqlrc', '--single-transaction', '--set', 'ON_ERROR_STOP=1',
          '--file', path], 'Global role restoration');
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
    await client.query('CREATE DATABASE group_planner_recovery WITH ALLOW_CONNECTIONS false');
    await client.query('REVOKE ALL PRIVILEGES ON DATABASE group_planner_recovery FROM PUBLIC');
    await client.query('ALTER DATABASE group_planner_recovery WITH ALLOW_CONNECTIONS true');
    command('pg_restore', ['--dbname', 'group_planner_recovery', '--single-transaction', '--exit-on-error',
      join(directory, 'database.dump')], 'Database restoration');
    if (restoreMetadata) {
      const metadata = manifest.databaseMetadata;
      if (!metadata) throw new Error('Cannot restore database metadata: backup manifest has no metadata');
      if (!metadata.aclEntries) throw new Error('Cannot restore database metadata: backup has no database ACL entries');
      if (!/^[a-z_][a-z0-9_$]{0,62}$/i.test(metadata.owner)
        || metadata.owner.startsWith('pg_')) throw new Error('Invalid source database owner');
      if (metadata.aclEntries.some(entry => entry.grantee !== null
        && (!/^[a-z_][a-z0-9_$]{0,62}$/i.test(entry.grantee) || entry.grantee.startsWith('pg_')))
        || metadata.settings.some(setting => setting.role !== null
          && (!/^[a-z_][a-z0-9_$]{0,62}$/i.test(setting.role) || setting.role.startsWith('pg_')))) {
        throw new Error('Invalid source role name in database metadata');
      }
      const roles = new Set<string>([metadata.owner]);
      for (const entry of metadata.aclEntries) if (entry.grantee) roles.add(entry.grantee);
      for (const setting of metadata.settings) if (setting.role) roles.add(setting.role);
      for (const role of roles) {
        const exists = await client.query<{ exists: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists', [role],
        );
        if (!exists.rows[0]?.exists) throw new Error(`Source database metadata role is missing: ${role}`);
      }
      await client.query('REVOKE ALL PRIVILEGES ON DATABASE group_planner_recovery FROM PUBLIC');
      for (const role of roles) {
        const revokeSql = (await client.query<{ sql: string }>(
          'SELECT format($1::text, $2::text, $3::text) AS sql',
          ['REVOKE ALL PRIVILEGES ON DATABASE %I FROM %I', 'group_planner_recovery', role],
        )).rows[0].sql;
        await client.query(revokeSql);
      }
      const ownerSql = (await client.query<{ sql: string }>(
        'SELECT format($1::text, $2::text, $3::text) AS sql',
        ['ALTER DATABASE %I OWNER TO %I', 'group_planner_recovery', metadata.owner],
      )).rows[0].sql;
      await client.query(ownerSql);
      for (const entry of metadata.aclEntries) {
        if (entry.grantee === null) {
          await client.query(`GRANT ${entry.privilege} ON DATABASE group_planner_recovery TO PUBLIC${entry.grantable ? ' WITH GRANT OPTION' : ''}`);
        } else {
          const grantSql = (await client.query<{ sql: string }>(
            'SELECT format($1::text, $2::text, $3::text) AS sql',
            ['GRANT ' + entry.privilege + ' ON DATABASE %I TO %I' + (entry.grantable ? ' WITH GRANT OPTION' : ''),
              'group_planner_recovery', entry.grantee],
          )).rows[0].sql;
          await client.query(grantSql);
        }
      }
      const resetDatabaseSql = (await client.query<{ sql: string }>(
        'SELECT format($1::text, $2::text) AS sql', ['ALTER DATABASE %I RESET ALL', 'group_planner_recovery'],
      )).rows[0].sql;
      await client.query(resetDatabaseSql);
      for (const role of new Set(metadata.settings.map(setting => setting.role).filter(
        (role): role is string => role !== null,
      ))) {
        const resetRoleSql = (await client.query<{ sql: string }>(
          'SELECT format($1::text, $2::text, $3::text) AS sql',
          ['ALTER ROLE %I IN DATABASE %I RESET ALL', role, 'group_planner_recovery'],
        )).rows[0].sql;
        await client.query(resetRoleSql);
      }
      for (const setting of metadata.settings) {
        for (const value of setting.values) {
          const equals = value.indexOf('=');
          if (equals < 1 || !/^[a-z_][a-z0-9_$]*$/i.test(value.slice(0, equals))
            || value.slice(equals + 1).includes('\0')) {
            throw new Error('Invalid source database setting');
          }
          const key = value.slice(0, equals);
          const settingValue = value.slice(equals + 1);
          const parts = listQuotedSettings.has(key.toLowerCase())
            ? parseRecoverySettingList(settingValue) : [settingValue];
          const valueSql = parts.length ? `= ${(await client.query<{ sql: string }>(
            `SELECT string_agg(format('%L', item), ', ' ORDER BY position) AS sql
             FROM unnest($1::text[]) WITH ORDINALITY AS entries(item, position)`, [parts],
          )).rows[0].sql}` : 'FROM CURRENT';
          let sql: string;
          if (setting.role === null) {
            sql = (await client.query<{ sql: string }>(
              'SELECT format($1::text, $2::text, $3::text, $4::text) AS sql',
              ['ALTER DATABASE %I SET %I %s', 'group_planner_recovery', key, valueSql],
            )).rows[0].sql;
          } else {
            sql = (await client.query<{ sql: string }>(
              'SELECT format($1::text, $2::text, $3::text, $4::text, $5::text) AS sql',
              ['ALTER ROLE %I IN DATABASE %I SET %I %s',
                setting.role, 'group_planner_recovery', key, valueSql],
            )).rows[0].sql;
          }
          if (parts.length) {
            await client.query(sql);
          } else {
            // FROM CURRENT retains an empty list without turning it into a quoted empty element.
            await client.query('BEGIN');
            try {
              await client.query('SELECT pg_catalog.set_config($1, $2, true)', [key, settingValue]);
              await client.query(sql);
              await client.query('COMMIT');
            } catch (error) {
              await client.query('ROLLBACK');
              throw error;
            }
          }
        }
      }
      const ownerCheck = await client.query<{ owner: string }>(
        `SELECT pg_get_userbyid(d.datdba) AS owner FROM pg_database d
         WHERE d.datname = 'group_planner_recovery'`,
      );
      if (ownerCheck.rows[0]?.owner !== metadata.owner) {
        throw new Error('Database metadata replay did not restore the source database owner');
      }
      const aclCheck = await client.query<{
        grantee: string | null; grantor: string; privilege: string; grantable: boolean;
      }>(`
        SELECT CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END AS grantee,
          pg_get_userbyid(a.grantor) AS grantor, a.privilege_type AS privilege, a.is_grantable AS grantable
        FROM pg_database d CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a
        WHERE d.datname = 'group_planner_recovery'
      `);
      const actualAcl = new Set(aclCheck.rows.map(entry =>
        JSON.stringify([entry.grantee, entry.grantor, entry.privilege, entry.grantable])));
      const expectedAcl = new Set(metadata.aclEntries.map(entry =>
        JSON.stringify([entry.grantee, entry.grantor, entry.privilege, entry.grantable])));
      if (actualAcl.size !== expectedAcl.size
        || [...expectedAcl].some(entry => !actualAcl.has(entry))) {
        throw new Error(`Database metadata replay did not restore the source database ACL; expected ${JSON.stringify([...expectedAcl].sort())}; actual ${JSON.stringify([...actualAcl].sort())}`);
      }
      await verifyRecoveryDatabaseSettings(client, metadata.settings);
    }
  } finally {
    await client.end();
  }
}
