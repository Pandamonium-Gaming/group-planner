import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getPrisma } from '../src/server/data/prisma.ts';
import { validateGroupIcon } from '../src/server/groups/icon-validation.ts';

const sourceProjects = {
  development: 'uphtjyfuuhhekvwtzgon',
  production: 'yrwgqjjwmsryhyvybyqe',
} as const;

type SourceProject = keyof typeof sourceProjects;

export function validateIconMigrationTarget(connectionString: string) {
  const target = new URL(connectionString);
  const database = target.pathname.slice(1);
  if (!['postgres:', 'postgresql:'].includes(target.protocol)
    || !['localhost', '127.0.0.1', '[::1]', 'db'].includes(target.hostname)
    || !['group_planner', 'group_planner_rehearsal', 'group_planner_rehearsal_validation',
      'group_planner_icon_transfer_validation', 'group_planner_production_rehearsal_validation',
      'group_planner_production_snapshot_working'].includes(database)
    || target.search || target.hash) {
    throw new Error('Group icon migration target must be an approved local working database');
  }
  return target;
}

export function validateIconTransferTarget(connectionString: string) {
  const url = validateIconMigrationTarget(connectionString);
  if (!['/group_planner_rehearsal_validation', '/group_planner_icon_transfer_validation',
    '/group_planner_production_rehearsal_validation', '/group_planner_production_snapshot_working'].includes(url.pathname)) {
    throw new Error('Icon transfer import is limited to disposable local validation databases');
  }
  return url;
}

export function validateIconMigrationSource(source: string, project: string) {
  if (project !== 'development' && project !== 'production') {
    throw new Error('ICON_MIGRATION_SOURCE must be development or production');
  }
  const url = new URL(source);
  if (url.protocol !== 'https:' || url.hostname !== `${sourceProjects[project as SourceProject]}.supabase.co`
    || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Icon source URL does not match the explicitly selected Supabase project');
  }
  return url;
}

export function validateIconMigrationStorageEndpoint(endpoint: string) {
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol)
    || !['localhost', '127.0.0.1', '[::1]', 'garage'].includes(url.hostname)
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Group icon migration storage must be an approved local endpoint');
  }
  return url;
}

export function legacyIconObjectPath(iconUrl: string, sourceUrl: URL, bucket: string): string | null {
  if (iconUrl.startsWith('/api/group/icons?')) return null;
  const icon = new URL(iconUrl);
  if (icon.hostname !== sourceUrl.hostname) return null;
  const prefix = `/storage/v1/object/public/${encodeURIComponent(bucket)}/`;
  if (!icon.pathname.startsWith(prefix)) {
    throw new Error('A source-project icon URL does not use the configured public icon bucket');
  }
  const objectPath = icon.pathname.slice(prefix.length).split('/').map(decodeURIComponent).join('/');
  if (!objectPath || objectPath.split('/').some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\0'))) {
    throw new Error('Invalid legacy icon object path');
  }
  return objectPath;
}

type IconMigrationCandidate = { id: string; oldUrl: string; objectPath: string };
type IconMigrationOperations = {
  upload: (key: string, objectPath: string) => Promise<void>;
  update: (candidate: IconMigrationCandidate, newUrl: string) => Promise<number>;
  remove: (key: string) => Promise<void>;
};

export async function migrateIconCandidate(candidate: IconMigrationCandidate, operations: IconMigrationOperations) {
  const version = randomUUID();
  const key = `${candidate.id}/icon/${version}`;
  let uploaded = false;
  let updateMayHaveCommitted = false;
  try {
    await operations.upload(key, candidate.objectPath);
    uploaded = true;
    const newUrl = `/api/group/icons?group_id=${encodeURIComponent(candidate.id)}&v=${version}`;
    updateMayHaveCommitted = true;
    const updated = await operations.update(candidate, newUrl);
    updateMayHaveCommitted = false;
    if (updated !== 1) throw new Error('Group icon changed during migration');
  } catch (error) {
    if (uploaded && updateMayHaveCommitted) {
      console.error(`[group-icon-migration] Database update outcome is unknown for group ${candidate.id}; retained object ${key}. Inspect the database and storage before retrying.`);
    } else if (uploaded) {
      try {
        await operations.remove(key);
      } catch (cleanupError) {
        console.error(`[group-icon-migration] Failed to clean up an unreferenced object for group ${candidate.id}:`, cleanupError);
      }
    }
    throw error;
  }
}

function getObjectStore() {
  const endpoint = process.env.S3_ENDPOINT;
  const accessKey = process.env.S3_ACCESS_KEY;
  const secretKey = process.env.S3_SECRET_KEY;
  const bucket = process.env.S3_BUCKET;
  if (!endpoint || !accessKey || !secretKey || !bucket) {
    throw new Error('Standalone S3 storage configuration is incomplete');
  }
  validateIconMigrationStorageEndpoint(endpoint);
  return {
    bucket,
    client: new S3Client({
      endpoint,
      region: process.env.S3_REGION || 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
    }),
  };
}

async function run() {
  const apply = process.argv.slice(2);
  if (apply.length > 1 || (apply.length === 1 && apply[0] !== '--apply' && apply[0] !== '--dry-run')) {
    throw new Error('Usage: migrate-group-icons.mts [--dry-run|--apply]');
  }
  const shouldApply = apply[0] === '--apply';
  const project = process.env.ICON_MIGRATION_SOURCE;
  const sourceUrl = process.env.ICON_MIGRATION_SUPABASE_URL;
  const targetUrl = process.env.APP_DATABASE_URL;
  if (!project || !sourceUrl || !targetUrl) {
    throw new Error('ICON_MIGRATION_SOURCE, ICON_MIGRATION_SUPABASE_URL and APP_DATABASE_URL are required');
  }
  const source = validateIconMigrationSource(sourceUrl, project);
  validateIconMigrationTarget(targetUrl);
  if (shouldApply && process.env.GROUP_ICON_MIGRATION_TARGET !== 'local') {
    throw new Error('Set GROUP_ICON_MIGRATION_TARGET=local to confirm the working database target');
  }
  const bucket = process.env.NEXT_PUBLIC_GUILD_ICON_BUCKET || 'aoc-guild-icons';
  const groups = await getPrisma().groups.findMany({
    where: { group_icon_url: { not: null } },
    select: { id: true, group_icon_url: true },
    orderBy: { id: 'asc' },
  });
  const candidates = groups.flatMap(group => {
    if (!group.group_icon_url) return [];
    const objectPath = legacyIconObjectPath(group.group_icon_url, source, bucket);
    return objectPath ? [{ id: group.id, oldUrl: group.group_icon_url, objectPath }] : [];
  });

  if (!shouldApply) {
    console.log(`Dry run only: ${candidates.length} legacy icons found in ${groups.length} groups; no objects or database rows changed.`);
    return;
  }

  const sourceKey = process.env.ICON_MIGRATION_SUPABASE_ANON_KEY;
  if (!sourceKey) throw new Error('ICON_MIGRATION_SUPABASE_ANON_KEY is required for --apply');
  const storage = createClient(source.href, sourceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const objectStore = getObjectStore();
  let copied = 0;
  let failed = 0;

  try {
    for (const group of candidates) {
      try {
        await migrateIconCandidate(group, {
          upload: async (key, objectPath) => {
            const { data, error } = await storage.storage.from(bucket).download(objectPath);
            if (error || !data) throw new Error(`Failed to download source icon${error ? `: ${error.message}` : ''}`);
            const bytes = Buffer.from(await data.arrayBuffer());
            const contentType = data.type || 'application/octet-stream';
            validateGroupIcon(bytes, contentType);
            await objectStore.client.send(new PutObjectCommand({
              Bucket: objectStore.bucket, Key: key, Body: bytes, ContentType: contentType,
            }));
          },
          update: async (candidate, newUrl) => {
            const result = await getPrisma().groups.updateMany({
              where: { id: candidate.id, group_icon_url: candidate.oldUrl },
              data: { group_icon_url: newUrl },
            });
            return result.count;
          },
          remove: async key => {
            await objectStore.client.send(new DeleteObjectCommand({ Bucket: objectStore.bucket, Key: key }));
          },
        });
        copied++;
      } catch (error) {
        failed++;
        console.error(`[group-icon-migration] Failed to migrate icon for group ${group.id}:`, error);
      }
    }
  } finally {
    objectStore.client.destroy();
  }
  console.log(`Icon migration complete: ${copied} copied, ${failed} failed, ${groups.length - candidates.length} already external or standalone.`);
  if (failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch(error => {
    console.error(error instanceof Error ? error.message : 'Group icon migration failed');
    process.exitCode = 1;
  });
}
