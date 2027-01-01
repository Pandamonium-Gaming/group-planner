import { sha256, type IconTransferManifest } from './icon-transfer-bundle.mts';
import { validateIconTransferTarget } from './migrate-group-icons.mts';

export type IconTransferDestination = {
  databaseUrl: string;
  endpoint: URL;
  bucket: string;
  region: string;
  remote: boolean;
};

export function validateDestinationDatabase(databaseUrl: string) {
  const database = new URL(databaseUrl);
  const databaseLocal = ['localhost', '127.0.0.1', '[::1]'].includes(database.hostname);
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || !database.username
    || !database.pathname.slice(1) || database.hash) {
    throw new Error('Invalid destination PostgreSQL URL');
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Disabling TLS certificate verification is not permitted');
  }
  if (database.hostname.endsWith('.supabase.co') || database.hostname.endsWith('.supabase.com')) {
    throw new Error('Supabase endpoints cannot be used as an icon transfer destination');
  }
  if (databaseLocal) {
    validateIconTransferTarget(databaseUrl);
  } else if (database.searchParams.getAll('sslmode').length !== 1
    || database.searchParams.get('sslmode') !== 'verify-full'
    || [...database.searchParams.keys()].some(key => key !== 'sslmode')) {
    throw new Error('Remote destination PostgreSQL must use sslmode=verify-full without other URL parameters');
  }
  return { database, remote: !databaseLocal };
}

export function validateIconTransferDestination(
  databaseUrl: string, endpointValue: string, bucket: string, region: string,
): IconTransferDestination {
  const { remote } = validateDestinationDatabase(databaseUrl);
  const endpoint = new URL(endpointValue);
  const databaseLocal = !remote;
  const storageLocal = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (databaseLocal !== storageLocal) throw new Error('Database and storage must both be local or both be remote');
  if ((storageLocal ? !['http:', 'https:'].includes(endpoint.protocol) : endpoint.protocol !== 'https:')
    || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw new Error('Invalid destination object-storage endpoint');
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..')
    || !/^[a-zA-Z0-9-]+$/.test(region)) {
    throw new Error('Invalid destination bucket or region');
  }
  return { databaseUrl, endpoint, bucket, region, remote };
}

export function iconTransferApproval(destination: IconTransferDestination, manifest: IconTransferManifest) {
  const database = new URL(destination.databaseUrl);
  return sha256(JSON.stringify({
    version: 1,
    database: {
      host: database.hostname, port: database.port || '5432',
      database: database.pathname, user: database.username, sslmode: database.searchParams.get('sslmode'),
    },
    storage: { endpoint: destination.endpoint.href, bucket: destination.bucket, region: destination.region },
    manifest,
  }));
}

export async function assertIconObjectPrivate(destination: IconTransferDestination, key: string) {
  const path = [destination.bucket, ...key.split('/')].map(encodeURIComponent).join('/');
  const response = await fetch(new URL(path, destination.endpoint), {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (response.status !== 403) {
    throw new Error(`Anonymous object access was not explicitly denied (HTTP ${response.status})`);
  }
}
