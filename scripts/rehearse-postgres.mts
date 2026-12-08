import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { Client } from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
type TableDigest = { count: number; digest: string };
type Manifest = Record<string, TableDigest>;
type RehearsalSource = 'development' | 'production';

type ExternalForeignKey = { table_name: string; constraint_name: string; definition: string };

export function validateExternalForeignKeys(keys: ExternalForeignKey[]) {
  for (const key of keys) {
    if (key.table_name !== 'users' || key.constraint_name !== 'users_id_fkey'
      || key.definition !== 'FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE') {
      throw new Error('Unsupported cross-schema foreign key; inspect source schema before restoring');
    }
  }
}

export function standaloneRestoreList(list: string, keys: ExternalForeignKey[]) {
  validateExternalForeignKeys(keys);
  let removed = 0;
  const result = list.split('\n').map(line => {
    if (!line.startsWith(';') && /^\d+; \d+ \d+ FK CONSTRAINT public users users_id_fkey \S+\s*$/.test(line)
      && keys.some(key => key.constraint_name === 'users_id_fkey')) {
      removed++;
      return `; ${line}`;
    }
    return line;
  }).join('\n');
  if (removed !== keys.length) throw new Error('Foreign key archive inventory differs from inspected source');
  return result;
}

export function validateRehearsalTarget(targetValue: string, source: RehearsalSource = 'development') {
  const target = new URL(targetValue);
  if (!['postgres:', 'postgresql:'].includes(target.protocol)) {
    throw new Error('Expected PostgreSQL URLs');
  }
  const databases = source === 'production'
    ? ['group_planner_production_mirror', 'group_planner_production_snapshot_validation']
    : ['group_planner_rehearsal'];
  if (!['127.0.0.1', 'localhost'].includes(target.hostname)
    || !databases.some(database => target.pathname === `/${database}`) || target.search || target.hash) {
    throw new Error(`Target must be a loopback ${databases.join(' or ')} database without URL parameters`);
  }
  return target;
}

export function validateRehearsalUrls(sourceValue: string, targetValue: string, sourceName: RehearsalSource = 'development') {
  const source = new URL(sourceValue);
  const target = validateRehearsalTarget(targetValue, sourceName);
  if (!['postgres:', 'postgresql:'].includes(source.protocol)) throw new Error('Expected PostgreSQL source URL');
  const project = sourceName === 'production' ? 'yrwgqjjwmsryhyvybyqe' : 'uphtjyfuuhhekvwtzgon';
  const direct = source.hostname === `db.${project}.supabase.co`;
  const pooled = source.hostname.endsWith('.pooler.supabase.com')
    && decodeURIComponent(source.username) === `postgres.${project}`;
  if ((!direct && !pooled) || source.pathname !== '/postgres' || source.hash
    || [...source.searchParams.keys()].some(key => key !== 'sslmode')) {
    throw new Error(`Rehearsal source must be the ${sourceName} Supabase project`);
  }
  return { source, target };
}

function commandEnvironment(url: URL, readOnly: boolean): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PGHOST: url.hostname, PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGSSLMODE: readOnly ? 'require' : 'disable',
    PGOPTIONS: readOnly ? '-c default_transaction_read_only=on -c statement_timeout=120000'
      : '-c statement_timeout=120000',
  };
}

function command(name: string, args: string[], url: URL, readOnly: boolean) {
  const result = spawnSync(name, args, {
    env: commandEnvironment(url, readOnly), encoding: 'utf8', windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    // Dump/restore diagnostics can contain rows or credentials: keep them local.
    throw new Error(`${name} failed; exit ${result.status ?? 'unavailable'}. Verify PostgreSQL client tools and database access.`);
  }
  return result.stdout;
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

export async function readTableManifest(client: Client): Promise<Manifest> {
  await client.query("SET TIME ZONE 'UTC'");
  const tables = await client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
  );
  const result: Manifest = {};
  for (const { tablename } of tables.rows) {
    const table = `public.${quoteIdentifier(tablename)}`;
    const { rows } = await client.query<TableDigest>(`
      SELECT count(*)::integer AS count,
        md5(coalesce(string_agg(row_digest, '' ORDER BY row_digest), '')) AS digest
      FROM (SELECT md5(to_jsonb(t)::text) AS row_digest FROM ${table} t) digests
    `);
    result[tablename] = rows[0];
  }
  return result;
}

export function assertManifestsMatch(source: Manifest, target: Manifest) {
  assert.deepEqual(Object.keys(target).sort(), Object.keys(source).sort(), 'Table inventory differs');
  for (const name of Object.keys(source)) {
    assert.deepEqual(target[name], source[name], `Row count/content mismatch in ${name}`);
  }
}

async function run() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--production')) {
    throw new Error('Usage: rehearse-postgres.mts [--production]');
  }
  const sourceName: RehearsalSource = args[0] === '--production' ? 'production' : 'development';
  const { source, target } = validateRehearsalUrls(
    sourceName === 'production' ? process.env.REHEARSAL_SOURCE_DATABASE_URL || '' : process.env.DATABASE_URL || '',
    sourceName === 'production' ? process.env.REHEARSAL_PRODUCTION_DATABASE_URL || '' : process.env.REHEARSAL_DATABASE_URL || '',
    sourceName,
  );
  const sourceClient = new Client({ connectionString: source.href, connectionTimeoutMillis: 15000 });
  const targetClient = new Client({ connectionString: target.href, connectionTimeoutMillis: 15000 });
  const directory = resolve(root, '.backups', `rehearsal-${sourceName}-${new Date().toISOString().replaceAll(/[:.]/g, '-')}`);
  const archive = resolve(directory, `${sourceName}-public.dump`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let expected: Manifest;
  let externalKeys: ExternalForeignKey[];
  // Finish all source access before opening a writable target connection.
  await sourceClient.connect();
  try {
    await sourceClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await sourceClient.query("SET LOCAL statement_timeout='120s'");
    const snapshot = (await sourceClient.query<{ snapshot: string }>('SELECT pg_export_snapshot() AS snapshot')).rows[0].snapshot;
    externalKeys = (await sourceClient.query<ExternalForeignKey>(`
      SELECT owned.relname AS table_name, c.conname AS constraint_name,
        pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c
      JOIN pg_class owned ON owned.oid=c.conrelid
      JOIN pg_class referenced ON referenced.oid=c.confrelid
      JOIN pg_namespace n ON n.oid=referenced.relnamespace
      WHERE c.contype='f' AND c.connamespace='public'::regnamespace AND n.nspname<>'public'
    `)).rows;
    validateExternalForeignKeys(externalKeys);
    expected = await readTableManifest(sourceClient);
    command('pg_dump', [
      '--format=custom', '--schema=public', '--no-owner', '--no-acl',
      `--snapshot=${snapshot}`, '--file', archive,
    ], source, true);
    await sourceClient.query('COMMIT');
  } finally { await sourceClient.end(); }
  await writeFile(resolve(directory, 'source-manifest.json'), JSON.stringify(expected, null, 2), { mode: 0o600 });
  const restoreList = resolve(directory, 'standalone-restore.list');
  await writeFile(restoreList, standaloneRestoreList(
    command('pg_restore', ['--list', archive], target, false), externalKeys,
  ), { mode: 0o600 });
  await writeFile(resolve(directory, 'schema-adjustments.json'), JSON.stringify({
    source: sourceName,
    omittedForeignKeys: externalKeys,
    reason: 'Application IDs are preserved; Supabase auth users and login credentials are not copied.',
  }, null, 2), { mode: 0o600 });
  console.log(`Read-only ${sourceName} dump completed: ${Object.keys(expected).length} tables. Source disconnected.`);

  await targetClient.connect();
  try {
    const { rows } = await targetClient.query<{ count: number }>(
      "SELECT count(*)::integer FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','v','m','S')",
    );
    if (rows[0].count !== 0) throw new Error('Target is not empty; refusing to overwrite an existing rehearsal');
    const existingAuth = await targetClient.query("SELECT 1 FROM pg_namespace WHERE nspname IN ('auth','authjs')");
    if (existingAuth.rowCount) throw new Error('Target already has auth schemas; refusing to overwrite');
    await targetClient.query('BEGIN');
    try {
      await targetClient.query(await readFile(resolve(root, 'docker', 'rehearsal', 'bootstrap.sql'), 'utf8'));
      // The exact empty, local rehearsal schema is replaced by the archive.
      await targetClient.query('DROP SCHEMA public');
      await targetClient.query('COMMIT');
    } catch (error) {
      await targetClient.query('ROLLBACK');
      throw error;
    }
    // pg_restore loads data before triggers are created, preventing alert/backfill side effects.
    command('pg_restore', [
      '--single-transaction', '--exit-on-error', '--no-owner', '--no-acl',
      '--use-list', restoreList, '--dbname', target.pathname.slice(1), archive,
    ], target, false);
    await targetClient.query(await readFile(resolve(root, 'docker', 'rehearsal', 'harden.sql'), 'utf8'));
    const actual = await readTableManifest(targetClient);
    assertManifestsMatch(expected, actual);
    const invalid = await targetClient.query("SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND NOT c.convalidated");
    if (invalid.rowCount) throw new Error('Unvalidated constraints remain in the restored target');
    await writeFile(resolve(directory, 'target-manifest.json'), JSON.stringify(actual, null, 2), { mode: 0o600 });
    console.log(`Standalone restore verified: ${Object.keys(actual).length} tables, exact row counts and content digests; constraints validated.`);
    console.log('No scheduler, webhook worker or production cutover was started.');
    console.log(`Local backup and validation manifests: ${directory}`);
  } finally { await targetClient.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch(error => {
    console.error(error instanceof Error ? error.message : 'PostgreSQL rehearsal failed');
    process.exitCode = 1;
  });
}
