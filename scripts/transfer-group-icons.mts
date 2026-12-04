import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client, type GetObjectCommandOutput } from '@aws-sdk/client-s3';
import pg from 'pg';
import { getPrisma } from '../src/server/data/prisma.ts';
import { getStandaloneGroupIcon } from '../src/server/groups/icon-service.ts';
import { validateGroupIcon } from '../src/server/groups/icon-validation.ts';
import {
  beginIconTransferBundle,
  readIconTransferBundle,
  sha256,
  standaloneIconUrl,
  type IconTransferEntry,
} from './icon-transfer-bundle.mts';
import {
  legacyIconObjectPath,
  validateIconMigrationSource,
  validateIconMigrationStorageEndpoint,
  validateIconMigrationTarget,
  validateIconTransferTarget,
} from './migrate-group-icons.mts';
import {
  assertIconObjectPrivate,
  iconTransferApproval,
  validateIconTransferDestination,
  type IconTransferDestination,
} from './icon-transfer-destination.mts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export { validateIconTransferTarget } from './migrate-group-icons.mts';

function getObjectStore(destination?: IconTransferDestination) {
  const endpoint = process.env.S3_ENDPOINT;
  const accessKey = process.env.S3_ACCESS_KEY;
  const secretKey = process.env.S3_SECRET_KEY;
  const bucket = process.env.S3_BUCKET;
  if (!endpoint || !accessKey || !secretKey || !bucket) {
    throw new Error('Standalone S3 storage configuration is incomplete');
  }
  const validatedEndpoint = destination?.endpoint ?? validateIconMigrationStorageEndpoint(endpoint);
  return {
    bucket,
    client: new S3Client({
      endpoint: validatedEndpoint.href,
      region: process.env.S3_REGION || 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
    }),
  };
}

async function exportBundle(directory: string) {
  const project = process.env.ICON_MIGRATION_SOURCE;
  const sourceUrlValue = process.env.ICON_MIGRATION_SUPABASE_URL;
  const sourceKey = process.env.ICON_MIGRATION_SUPABASE_ANON_KEY;
  const databaseUrl = process.env.APP_DATABASE_URL;
  if (!project || !sourceUrlValue || !sourceKey || !databaseUrl) {
    throw new Error('Export requires ICON_MIGRATION_SOURCE, ICON_MIGRATION_SUPABASE_URL, ICON_MIGRATION_SUPABASE_ANON_KEY and APP_DATABASE_URL');
  }
  const sourceUrl = validateIconMigrationSource(sourceUrlValue, project);
  validateIconMigrationTarget(databaseUrl);
  const sourceBucket = process.env.NEXT_PUBLIC_GUILD_ICON_BUCKET || 'aoc-guild-icons';
  const database = getPrisma();
  let bundle: Awaited<ReturnType<typeof beginIconTransferBundle>> | undefined;
  let storage: ReturnType<typeof createClient> | undefined;
  const unchanged: Array<{ groupId: string; urlSha256: string; reason: 'already-standalone' | 'external-url' }> = [];
  try {
    const groups = await database.groups.findMany({
      where: { group_icon_url: { not: null } },
      select: { id: true, group_icon_url: true },
      orderBy: { id: 'asc' },
    });
    bundle = await beginIconTransferBundle(directory, resolve(root, '.backups'));
    storage = createClient(sourceUrl.href, sourceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    for (const group of groups) {
      if (!group.group_icon_url) continue;
      if (group.group_icon_url.startsWith('/api/group/icons?')) {
        unchanged.push({ groupId: group.id, urlSha256: sha256(group.group_icon_url), reason: 'already-standalone' });
        continue;
      }
      const sourceObjectPath = legacyIconObjectPath(group.group_icon_url, sourceUrl, sourceBucket);
      if (!sourceObjectPath) {
        unchanged.push({ groupId: group.id, urlSha256: sha256(group.group_icon_url), reason: 'external-url' });
        continue;
      }
      const { data, error } = await storage.storage.from(sourceBucket).download(sourceObjectPath);
      if (error || !data) {
        throw new Error(`Unable to export source icon for group ${group.id}${error ? `: ${error.message}` : ''}`);
      }
      const bytes = Buffer.from(await data.arrayBuffer());
      const contentType = data.type || 'application/octet-stream';
      validateGroupIcon(bytes, contentType);
      await bundle.addObject({
        groupId: group.id,
        oldUrl: group.group_icon_url,
        sourceObjectPath,
        version: randomUUID(),
        contentType,
        bytes,
      });
    }
    const manifest = await bundle.finish({
      sourceProject: project,
      sourceUrl: sourceUrl.href,
      sourceBucket,
      unchanged,
    });
    console.log(`Icon bundle exported: ${manifest.entries.length} objects, ${manifest.unchanged.length} unchanged references. Source access was read-only.`);
    console.log(`Private transfer bundle: ${resolve(directory)}`);
  } catch (error) {
    await bundle?.abort();
    throw error;
  } finally {
    storage?.auth.stopAutoRefresh();
    await database.$disconnect();
  }
}

async function inspectTarget(
  manifest: Awaited<ReturnType<typeof readIconTransferBundle>>['manifest'],
  databaseUrl: string,
  destination?: IconTransferDestination,
) {
  if (!destination) validateIconTransferTarget(databaseUrl);
  process.env.APP_DATABASE_URL = databaseUrl;
  process.env.APP_DATA_BACKEND = 'postgres';
  const database = getPrisma();
  if (destination) {
    const target = new URL(databaseUrl);
    const identity = await database.$queryRaw<{ database: string; user: string; ssl: boolean }[]>`
      SELECT current_database() AS database, current_user AS "user",
        COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) AS ssl
    `;
    if (identity.length !== 1 || identity[0].database !== decodeURIComponent(target.pathname.slice(1))
      || identity[0].user !== decodeURIComponent(target.username) || (destination.remote && !identity[0].ssl)) {
      throw new Error('Destination database identity or TLS connection did not match the approved target');
    }
  }
  const rows = await database.groups.findMany({
    where: { group_icon_url: { not: null } },
    select: { id: true, group_icon_url: true },
    orderBy: { id: 'asc' },
  });
  const inventory = new Map([...manifest.entries, ...manifest.unchanged].map(reference => [reference.groupId, reference]));
  if (rows.length !== inventory.size || rows.some(row => !inventory.has(row.id))) {
    throw new Error('Destination group-icon inventory differs from the exported snapshot');
  }
  const current = new Map(rows.map(row => [row.id, row.group_icon_url]));
  for (const reference of manifest.unchanged) {
    const url = current.get(reference.groupId);
    if (!url || sha256(url) !== reference.urlSha256) {
      throw new Error(`Unchanged icon reference differs for group ${reference.groupId}`);
    }
  }
  for (const entry of manifest.entries) {
    const url = current.get(entry.groupId);
    if (!url || (sha256(url) !== entry.oldUrlSha256 && url !== standaloneIconUrl(entry.groupId, entry.version))) {
      throw new Error(`Legacy icon reference differs for group ${entry.groupId}`);
    }
  }
  return { database, current };
}

async function verifyStoredObject(
  client: S3Client, bucket: string, entry: IconTransferEntry, expectedBytes: Buffer,
) {
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: entry.objectKey }));
  if (!result.Body) throw new Error(`Stored icon for group ${entry.groupId} has no body`);
  const actual = Buffer.from(await result.Body.transformToByteArray());
  if (actual.length !== entry.byteLength || sha256(actual) !== entry.sha256
    || result.ContentType !== entry.contentType || !actual.equals(expectedBytes)) {
    throw new Error(`Stored icon for group ${entry.groupId} does not match the verified transfer bundle`);
  }
}

async function verifyApplicationIcon(entry: IconTransferEntry, expectedBytes: Buffer) {
  const icon = await getStandaloneGroupIcon(entry.groupId, entry.version);
  if (icon.contentType !== entry.contentType || !icon.body.equals(expectedBytes)
    || sha256(icon.body) !== entry.sha256) {
    throw new Error(`Application icon service returned unexpected content for group ${entry.groupId}`);
  }
}

function isPreconditionFailure(error: unknown) {
  return typeof error === 'object' && error !== null && '$metadata' in error
    && typeof error.$metadata === 'object' && error.$metadata !== null
    && 'httpStatusCode' in error.$metadata && error.$metadata.httpStatusCode === 412;
}

async function verifyConditionalWrites(client: S3Client, bucket: string, entry: IconTransferEntry) {
  const key = `${entry.groupId}/icon/transfer-check-${randomUUID()}`;
  let mayExist = false;
  try {
    mayExist = true;
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'probe', IfNoneMatch: '*' }));
    try {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'probe', IfNoneMatch: '*' }));
      throw new Error('Object storage ignored If-None-Match; refusing the import');
    } catch (error) {
      if (!isPreconditionFailure(error)) throw error;
    }
    try {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'probe', IfMatch: '"incorrect-etag"' }));
      throw new Error('Object storage ignored If-Match; refusing the import');
    } catch (error) {
      if (!isPreconditionFailure(error)) throw error;
    }
  } finally {
    if (mayExist) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }
}

async function writePrivateObject(
  destination: IconTransferDestination, client: S3Client, bucket: string, entry: IconTransferEntry, bytes: Buffer,
  exclusive?: () => Promise<void>,
) {
  const probe = Buffer.from('group-planner-icon-transfer-privacy-probe-v1');
  let existing: GetObjectCommandOutput | undefined;
  if (exclusive) {
    try {
      existing = await client.send(new GetObjectCommand({ Bucket: bucket, Key: entry.objectKey }));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    if (!existing) {
      await exclusive();
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: entry.objectKey, Body: probe,
        ContentType: 'application/octet-stream',
        Metadata: { 'icon-transfer-probe': entry.version },
      }));
    }
  } else {
    try {
      await client.send(new PutObjectCommand({
        Bucket: bucket, Key: entry.objectKey, Body: probe,
        ContentType: 'application/octet-stream',
        Metadata: { 'icon-transfer-probe': entry.version },
        IfNoneMatch: '*',
      }));
    } catch (error) {
      if (!isPreconditionFailure(error)) throw error;
    }
  }
  existing ??= await client.send(new GetObjectCommand({ Bucket: bucket, Key: entry.objectKey }));
  if (!existing.Body) throw new Error('Stored icon or privacy probe has no body');
  const stored = Buffer.from(await existing.Body.transformToByteArray());
  if (stored.equals(bytes) && existing.ContentType === entry.contentType) {
    await assertIconObjectPrivate(destination, entry.objectKey);
    return;
  }
  if (!stored.equals(probe) || existing.ContentType !== 'application/octet-stream'
    || existing.Metadata?.['icon-transfer-probe'] !== entry.version || !existing.ETag) {
    throw new Error(`Existing object ${entry.objectKey} does not match the bundle or its privacy probe`);
  }
  await assertIconObjectPrivate(destination, entry.objectKey);
  if (exclusive) await exclusive();
  await client.send(new PutObjectCommand({
    Bucket: bucket, Key: entry.objectKey, Body: bytes, ContentType: entry.contentType,
    Metadata: { sha256: entry.sha256 }, ...(exclusive ? {} : { IfMatch: existing.ETag }),
  }));
  await verifyStoredObject(client, bucket, entry, bytes);
  await assertIconObjectPrivate(destination, entry.objectKey);
}

function isNotFound(error: unknown) {
  return typeof error === 'object' && error !== null && '$metadata' in error
    && typeof error.$metadata === 'object' && error.$metadata !== null
    && 'httpStatusCode' in error.$metadata && error.$metadata.httpStatusCode === 404;
}

function transferApproval(destination: IconTransferDestination, manifest: Parameters<typeof iconTransferApproval>[1], garage: boolean) {
  const approval = iconTransferApproval(destination, manifest);
  return garage ? sha256(`garage-exclusive-v1:${approval}`) : approval;
}

async function planImport(bundlePath: string, databaseUrl: string, destination?: IconTransferDestination, garage = false) {
  const { manifest } = await readIconTransferBundle(bundlePath);
  try {
    const { current } = await inspectTarget(manifest, databaseUrl, destination);
    const already = manifest.entries.filter(entry =>
      current.get(entry.groupId) === standaloneIconUrl(entry.groupId, entry.version)).length;
    console.log(`Import plan valid: ${manifest.entries.length - already} icons ready, ${already} already imported, ${manifest.unchanged.length} unchanged references. No writes performed.`);
    if (destination) {
      const database = new URL(databaseUrl);
      console.log(`Destination database: ${database.hostname}:${database.port || '5432'}${database.pathname}; storage: ${destination.endpoint.origin}, bucket: ${destination.bucket}, region: ${destination.region}`);
      if (garage) console.log('Garage mode requires an exclusive, quiescent bucket; the database lock only coordinates this importer.');
      console.log(`Set ICON_TRANSFER_APPROVAL=${transferApproval(destination, manifest, garage)} to apply this exact bundle and destination after review.`);
    }
  } finally {
    await getPrisma().$disconnect();
  }
}

async function applyImport(bundlePath: string, databaseUrl: string, destination?: IconTransferDestination, garage = false) {
  if (!destination && process.env.GROUP_ICON_MIGRATION_TARGET !== 'local') {
    throw new Error('Set GROUP_ICON_MIGRATION_TARGET=local to confirm the disposable local destination');
  }
  const { manifest, entries } = await readIconTransferBundle(bundlePath);
  if (destination && process.env.ICON_TRANSFER_APPROVAL !== transferApproval(destination, manifest, garage)) {
    throw new Error('Destination and bundle approval does not match; review a new destination plan');
  }
  if (garage && (!destination || process.env.ICON_TRANSFER_EXCLUSIVE_BUCKET !== destination.bucket)) {
    throw new Error('Garage import requires ICON_TRANSFER_EXCLUSIVE_BUCKET to name the isolated bucket');
  }
  let objectStore: ReturnType<typeof getObjectStore> | undefined;
  let lock: pg.Client | undefined;
  let lockError: Error | undefined;
  let lockPid: number | undefined;
  let copied = 0;
  let already = 0;
  let failed = 0;
  try {
    if (garage) {
      lock = new pg.Client({ connectionString: databaseUrl });
      lock.on('error', error => { lockError = error; });
      await lock.connect();
      const result = await lock.query<{ acquired: boolean; pid: number }>(
        "SELECT pg_backend_pid() AS pid, pg_try_advisory_lock(hashtextextended('group-planner-icon-transfer', 0)) AS acquired",
      );
      if (!result.rows[0]?.acquired) throw new Error('Another Garage icon importer holds the database lock');
      lockPid = result.rows[0].pid;
    }
    const lockClient = lock;
    const assertLock = lockClient ? async () => {
      if (lockError) throw new Error('Garage importer database lock connection failed', { cause: lockError });
      const state = await lockClient.query<{ pid: number; held: boolean }>(`
        SELECT pg_backend_pid() AS pid, EXISTS (
          SELECT 1 FROM pg_locks WHERE pid = pg_backend_pid()
            AND locktype = 'advisory' AND granted
            AND classid::bigint = ((hashtextextended('group-planner-icon-transfer', 0) >> 32) & 4294967295)
            AND objid::bigint = (hashtextextended('group-planner-icon-transfer', 0) & 4294967295)
            AND objsubid = 1
        ) AS held
      `);
      if (lockError) throw new Error('Garage importer database lock connection failed', { cause: lockError });
      if (state.rows[0]?.pid !== lockPid || !state.rows[0].held) throw new Error('Garage importer database lock was lost');
    } : undefined;
    const { database, current } = await inspectTarget(manifest, databaseUrl, destination);
    objectStore = getObjectStore(destination);
    if (destination && !garage) {
      for (const entry of manifest.entries) await verifyConditionalWrites(objectStore.client, objectStore.bucket, entry);
    }
    for (const entry of manifest.entries) {
      const bytes = entries.get(entry.groupId);
      if (!bytes) throw new Error(`Verified transfer bytes are missing for group ${entry.groupId}`);
      const newUrl = standaloneIconUrl(entry.groupId, entry.version);
      if (current.get(entry.groupId) === newUrl) {
        await verifyStoredObject(objectStore.client, objectStore.bucket, entry, bytes);
        if (destination) await assertIconObjectPrivate(destination, entry.objectKey);
        await verifyApplicationIcon(entry, bytes);
        already++;
        continue;
      }
      try {
        if (destination) {
          await writePrivateObject(destination, objectStore.client, objectStore.bucket, entry, bytes, assertLock);
        } else {
          await objectStore.client.send(new PutObjectCommand({
            Bucket: objectStore.bucket,
            Key: entry.objectKey,
            Body: bytes,
            ContentType: entry.contentType,
            Metadata: { sha256: entry.sha256 },
          }));
          await verifyStoredObject(objectStore.client, objectStore.bucket, entry, bytes);
        }
        if (assertLock) await assertLock();
        const update = await database.groups.updateMany({
          where: { id: entry.groupId, group_icon_url: current.get(entry.groupId) },
          data: { group_icon_url: newUrl },
        });
        if (update.count !== 1) {
          throw new Error(`Group icon changed during import; retained object ${entry.objectKey} for safe reconciliation`);
        }
        await verifyApplicationIcon(entry, bytes);
        copied++;
      } catch (error) {
        failed++;
        console.error(`[icon-transfer] Import failed for group ${entry.groupId}; object ${entry.objectKey} was retained if its upload succeeded:`, error);
      }
    }
  } finally {
    objectStore?.client.destroy();
    try {
      await getPrisma().$disconnect();
    } finally {
      await lock?.end();
    }
  }
  console.log(`Icon bundle import complete: ${copied} copied, ${already} already imported, ${failed} failed, ${manifest.unchanged.length} unchanged.`);
  if (failed) process.exitCode = 1;
}

async function run() {
  const [mode, bundlePath, extra] = process.argv.slice(2);
  if (extra || !bundlePath || !['--export', '--plan', '--import', '--plan-destination', '--import-destination',
    '--plan-garage-destination', '--import-garage-destination'].includes(mode || '')) {
    throw new Error('Usage: transfer-group-icons.mts --export <new-bundle-path> | --plan|--import|--plan-destination|--import-destination|--plan-garage-destination|--import-garage-destination <bundle-path>');
  }
  if (mode === '--export') return exportBundle(bundlePath);
  const databaseUrl = process.env.ICON_TRANSFER_DATABASE_URL;
  if (!databaseUrl) throw new Error('ICON_TRANSFER_DATABASE_URL is required for --plan and --import');
  if (mode === '--plan') return planImport(bundlePath, databaseUrl);
  if (mode === '--import') return applyImport(bundlePath, databaseUrl);
  const { S3_ENDPOINT, S3_BUCKET, S3_REGION } = process.env;
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_REGION) throw new Error('Destination storage endpoint, bucket and region are required');
  const destination = validateIconTransferDestination(databaseUrl, S3_ENDPOINT, S3_BUCKET, S3_REGION);
  if (mode === '--plan-destination') return planImport(bundlePath, databaseUrl, destination);
  if (mode === '--plan-garage-destination') return planImport(bundlePath, databaseUrl, destination, true);
  if (mode === '--import-garage-destination') return applyImport(bundlePath, databaseUrl, destination, true);
  return applyImport(bundlePath, databaseUrl, destination);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch(error => {
    console.error(error instanceof Error ? error.message : 'Group icon transfer failed');
    process.exitCode = 1;
  });
}
