import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { MAX_GROUP_ICON_BYTES, validateGroupIcon } from '../src/server/groups/icon-validation.ts';
import { backupFileIntegrity } from './backup-file-integrity.mts';
import type { DatabaseMetadata } from './backup-manifest.mts';

export type IconReference = { groupId: string; version: string; key: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reference(groupId: string, url: string): IconReference {
  if (!uuid.test(groupId)) throw new Error('Snapshot contains an invalid group ID');
  const parsed = new URL(url, 'http://fixture.invalid');
  const version = parsed.searchParams.get('v');
  if (!version || !uuid.test(version)
    || url !== `/api/group/icons?group_id=${encodeURIComponent(groupId)}&v=${version}`) {
    throw new Error('Snapshot contains an unsupported icon reference');
  }
  return { groupId, version, key: `${groupId}/icon/${version}` };
}

export async function snapshotIconReferences(client: Client): Promise<IconReference[]> {
  const result = await client.query<{ id: string; group_icon_url: string }>(
    'SELECT id, group_icon_url FROM public.groups WHERE group_icon_url IS NOT NULL ORDER BY id',
  );
  return result.rows.map(row => reference(row.id, row.group_icon_url));
}

export async function archiveSnapshotIcon(s3: S3Client, bucket: string, icon: IconReference) {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: icon.key }));
  if (!object.Body || !object.ContentType) throw new Error('Snapshot icon has no body or content type');
  const reader = object.Body.transformToWebStream().getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  let done = false;
  try {
    while (!done) {
      const part = await reader.read();
      done = part.done;
      if (part.value) {
        length += part.value.byteLength;
        if (length > MAX_GROUP_ICON_BYTES) throw new Error('Snapshot icon exceeds the maximum size');
        chunks.push(Buffer.from(part.value));
      }
    }
  } finally {
    try {
      if (!done) await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
  const bytes = Buffer.concat(chunks, length);
  validateGroupIcon(bytes, object.ContentType);
  return { ...icon, contentType: object.ContentType, bytes: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex') };
}

type OnlineBackupOptions = {
  destination: string;
  database: Client;
  storage: S3Client;
  bucket: string;
  dumpGlobals: (path: string) => void;
  dumpDatabase: (path: string, snapshot: string) => void;
  afterSnapshot?: (client: Client) => Promise<void>;
};

export async function exportOnlineBackup(options: OnlineBackupOptions) {
  const { destination, database, storage, bucket, dumpGlobals, dumpDatabase, afterSnapshot } = options;
  await mkdir(destination, { mode: 0o700 });
  await database.connect();
  try {
    await database.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshotRow = (await database.query<{ snapshot: string; captured_at: Date }>(
      'SELECT pg_export_snapshot() AS snapshot, transaction_timestamp() AS captured_at',
    )).rows[0];
    const snapshot = snapshotRow.snapshot;
    if (!/^[0-9a-f-]+$/i.test(snapshot)) throw new Error('Invalid exported PostgreSQL snapshot');
    if (!(snapshotRow.captured_at instanceof Date) || !Number.isFinite(snapshotRow.captured_at.getTime())) {
      throw new Error('Invalid snapshot transaction time');
    }

    const metadata = (await database.query<DatabaseMetadata>(`
      SELECT d.datname AS name, pg_get_userbyid(d.datdba) AS owner, d.datacl::text AS acl,
        COALESCE((SELECT json_agg(json_build_object(
          'grantee', CASE WHEN a.grantee = 0 THEN NULL ELSE pg_get_userbyid(a.grantee) END,
          'grantor', pg_get_userbyid(a.grantor),
          'privilege', CASE a.privilege_type
            WHEN 'CREATE' THEN 'CREATE'
            WHEN 'CONNECT' THEN 'CONNECT'
            WHEN 'TEMPORARY' THEN 'TEMPORARY'
            ELSE 'UNKNOWN' END,
          'grantable', a.is_grantable
        ) ORDER BY a.grantee, a.privilege_type)
        FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a), '[]'::json) AS "aclEntries",
        COALESCE((SELECT json_agg(json_build_object(
          'role', CASE WHEN s.setrole = 0 THEN NULL ELSE pg_get_userbyid(s.setrole) END,
          'values', s.setconfig
        ) ORDER BY s.setrole)
        FROM pg_db_role_setting s WHERE s.setdatabase = d.oid), '[]'::json) AS settings
      FROM pg_database d WHERE d.datname = current_database()
    `)).rows[0];
    if (!metadata) throw new Error('Source database metadata is unavailable');
    const icons = await snapshotIconReferences(database);
    if (afterSnapshot) await afterSnapshot(database);
    dumpGlobals(join(destination, 'globals.sql'));
    dumpDatabase(join(destination, 'database.dump'), snapshot);
    const archive = await open(join(destination, 'icons.json'), 'wx', 0o600);
    try {
      await archive.writeFile('{"format":1,"objects":[');
      for (const [index, icon] of icons.entries()) {
        await archive.writeFile(`${index ? ',' : ''}${JSON.stringify(await archiveSnapshotIcon(storage, bucket, icon))}`);
      }
      await archive.writeFile(']}');
    } finally {
      await archive.close();
    }
    await database.query('COMMIT');

    const files = [];
    for (const name of ['globals.sql', 'database.dump', 'icons.json']) {
      files.push({ name, ...await backupFileIntegrity(join(destination, name)) });
    }
    await writeFile(join(destination, 'manifest.json'), JSON.stringify({
      format: 2, capturedAt: snapshotRow.captured_at.toISOString(), completedAt: new Date().toISOString(),
      databaseMetadata: metadata, files,
    }), { flag: 'wx', mode: 0o600 });
  } finally {
    await database.end();
  }
}

export async function exportLocalDatabaseBackup(options: {
  destination: string;
  databaseUrl: string;
  storage: S3Client;
  bucket: string;
  afterSnapshot?: (client: Client) => Promise<void>;
}) {
  let database: URL;
  try {
    database = new URL(options.databaseUrl);
  } catch {
    throw new Error('Invalid local PostgreSQL connection');
  }
  if (!['postgres:', 'postgresql:'].includes(database.protocol)
    || !['localhost', '127.0.0.1'].includes(database.hostname)
    || !database.username || !database.password || database.pathname === '/'
    || database.search || database.hash) {
    throw new Error('Backup requires a local PostgreSQL connection with a username, password and database');
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(PG|AWS_|RESTIC_|S3_|GP_BACKUP_)/i.test(key)
      || ['APP_DATABASE_URL', 'AUTH_DATABASE_URL', 'DATABASE_URL'].includes(key)) delete env[key];
  }
  Object.assign(env, {
    PGHOST: database.hostname, PGPORT: database.port || '5432',
    PGUSER: decodeURIComponent(database.username), PGPASSWORD: decodeURIComponent(database.password),
    PGDATABASE: decodeURIComponent(database.pathname.slice(1)), PGSSLMODE: 'disable',
  });
  function dump(program: string, args: string[]) {
    const result = spawnSync(program, args, { env, encoding: 'utf8', windowsHide: true });
    if (result.error) throw new Error(`${program} failed`, { cause: result.error });
    if (result.status !== 0) throw new Error(`${program} failed (exit ${result.status})`);
  }
  await exportOnlineBackup({
    destination: options.destination, database: new Client({ connectionString: database.href }),
    storage: options.storage, bucket: options.bucket, afterSnapshot: options.afterSnapshot,
    dumpGlobals: path => dump('pg_dumpall', ['--globals-only', '--no-role-passwords', '--file', path]),
    dumpDatabase: (path, snapshot) => dump('pg_dump', ['--format=custom', `--snapshot=${snapshot}`, '--file', path]),
  });
}
