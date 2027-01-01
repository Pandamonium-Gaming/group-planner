import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { validateDestinationDatabase } from './icon-transfer-destination.mts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
type Evidence = {
  format: 1;
  serverVersion: number;
  dumpVersion: string;
  schemaSha256: string;
  extensions: { name: string; version: string; schema: string }[];
  migrations: Record<string, string>;
};

function hash(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

function dumpEnvironment(database: URL, remote: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (/^PG/i.test(key)) delete env[key];
  if (process.env.PGSSLROOTCERT) env.PGSSLROOTCERT = process.env.PGSSLROOTCERT;
  return {
    ...env, PGHOST: database.hostname.replace(/^\[|\]$/g, ''), PGPORT: database.port || '5432',
    PGUSER: decodeURIComponent(database.username), PGPASSWORD: decodeURIComponent(database.password),
    PGDATABASE: decodeURIComponent(database.pathname.slice(1)), PGSSLMODE: remote ? 'verify-full' : 'disable',
    PGCLIENTENCODING: 'UTF8',
    PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=120000',
  };
}

function runDump(args: string[], database: URL, remote: boolean) {
  const result = spawnSync('pg_dump', args, {
    env: dumpEnvironment(database, remote), encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error('Schema inspection failed; check PostgreSQL client tools, TLS and database access');
  }
  return result.stdout;
}

async function migrationHashes() {
  const directory = resolve(root, 'prisma', 'migrations');
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const result: Record<string, string> = {};
  for (const name of files) result[name] = hash(await readFile(resolve(directory, name, 'migration.sql')));
  result['migration_lock.toml'] = hash(await readFile(resolve(directory, 'migration_lock.toml')));
  return result;
}

export async function inspectAdoptionSchema(connectionString: string): Promise<Evidence> {
  const { database, remote } = validateDestinationDatabase(connectionString);
  const client = new Client({ connectionString, connectionTimeoutMillis: 15000 });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='120s'");
    const identity = await client.query<{ database: string; user: string; ssl: boolean; server_version: number; snapshot: string }>(`
      SELECT current_database() AS database, current_user AS "user",
        COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS ssl,
        current_setting('server_version_num')::integer AS server_version, pg_export_snapshot() AS snapshot
    `);
    const row = identity.rows[0];
    if (!row || row.database !== decodeURIComponent(database.pathname.slice(1))
      || row.user !== decodeURIComponent(database.username) || (remote && !row.ssl)) {
      throw new Error('Destination database identity or TLS connection did not match');
    }
    const extensions = await client.query<{ name: string; version: string; schema: string }>(`
      SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace ORDER BY e.extname
    `);
    const dumpVersion = runDump(['--version'], database, remote).trim();
    const schema = runDump([
      '--schema-only', '--schema=public', '--no-owner', '--no-acl',
      '--quote-all-identifiers', `--snapshot=${row.snapshot}`,
    ], database, remote).replace(/^\\(?:un)?restrict [^\r\n]+(?:\r?\n|$)/gm, '').replaceAll('\r\n', '\n');
    const evidence: Evidence = {
      format: 1, serverVersion: row.server_version, dumpVersion,
      schemaSha256: hash(schema), extensions: extensions.rows, migrations: await migrationHashes(),
    };
    await client.query('COMMIT');
    return evidence;
  } finally { await client.end(); }
}

export function compareAdoptionEvidence(expected: Evidence, actual: Evidence) {
  return {
    serverVersionMatches: expected.serverVersion === actual.serverVersion,
    dumpVersionMatches: expected.dumpVersion === actual.dumpVersion,
    schemaMatches: expected.schemaSha256 === actual.schemaSha256,
    extensionsMatch: JSON.stringify(expected.extensions) === JSON.stringify(actual.extensions),
    migrationFilesMatch: JSON.stringify(expected.migrations) === JSON.stringify(actual.migrations),
  };
}

async function evidencePath(path: string) {
  const backupRoot = resolve(root, '.backups');
  const rootInfo = await lstat(backupRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('Backup root must be a regular directory');
  const realRoot = await realpath(backupRoot);
  const absolute = resolve(path);
  const parent = await realpath(dirname(absolute));
  const resolved = resolve(parent, basename(absolute));
  const relativePath = relative(realRoot, resolved);
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error('Schema evidence must be stored under the protected backup directory');
  }
  return resolved;
}

async function run() {
  const [mode, path, extra] = process.argv.slice(2);
  if (extra || !path || !['--capture', '--compare'].includes(mode || '')) {
    throw new Error('Usage: check-adoption-schema.mts --capture|--compare <protected-evidence-file>');
  }
  const databaseUrl = process.env.ADOPTION_DATABASE_URL;
  if (!databaseUrl) throw new Error('ADOPTION_DATABASE_URL is required');
  const file = await evidencePath(path);
  const actual = await inspectAdoptionSchema(databaseUrl);
  if (mode === '--capture') {
    await writeFile(file, `${JSON.stringify(actual, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log('Read-only schema evidence captured. Review it before using it as a comparison reference.');
    return;
  }
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new Error('Invalid schema evidence file');
  const expected = JSON.parse(await readFile(file, 'utf8')) as Evidence;
  if (expected.format !== 1 || typeof expected.schemaSha256 !== 'string'
    || !/^[0-9a-f]{64}$/.test(expected.schemaSha256) || !Array.isArray(expected.extensions)
    || !expected.migrations || typeof expected.migrations !== 'object') {
    throw new Error('Invalid schema evidence format');
  }
  const comparison = compareAdoptionEvidence(expected, actual);
  for (const [name, matches] of Object.entries(comparison)) console.log(`${name}: ${matches ? 'match' : 'DIFFERENT'}`);
  console.log('No migrations were applied or marked. Matching evidence does not establish privileges, data parity or migration safety.');
  if (Object.values(comparison).some(matches => !matches)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch(error => {
    console.error(error instanceof Error ? error.message : 'Schema inspection failed');
    process.exitCode = 1;
  });
}
