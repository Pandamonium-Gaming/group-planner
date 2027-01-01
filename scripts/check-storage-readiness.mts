import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { connect, checkServerIdentity } from 'node:tls';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';

function checkExpiry(certificate: X509Certificate, label: string, days: number) {
  const expiry = Date.parse(certificate.validTo);
  if (!Number.isFinite(expiry) || expiry <= Date.now() + days * 86_400_000) {
    throw new Error(`${label} expires within ${days} days or has an invalid expiry`);
  }
}

async function checkEndpointCertificate(endpoint: URL, days: number) {
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, '');
  await new Promise<void>((resolve, reject) => {
    const socket = connect({
      host: hostname,
      port: endpoint.port ? Number(endpoint.port) : 443,
      servername: isIP(hostname) ? undefined : hostname,
      checkServerIdentity: (_name, certificate) => checkServerIdentity(hostname, certificate),
    });
    socket.setTimeout(10_000, () => socket.destroy(new Error('Storage TLS connection timed out')));
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      try {
        const peer = socket.getPeerCertificate();
        if (!peer.raw) throw new Error('Storage endpoint did not provide a certificate');
        checkExpiry(new X509Certificate(peer.raw), 'Storage endpoint certificate', days);
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        socket.destroy();
      }
    });
  });
}

async function main() {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_HEALTHCHECK_KEY } = process.env;
  if (!S3_ENDPOINT || !S3_REGION || !S3_BUCKET || !S3_ACCESS_KEY || !S3_SECRET_KEY || !S3_HEALTHCHECK_KEY) {
    throw new Error('Storage endpoint, region, bucket, credentials and S3_HEALTHCHECK_KEY are required');
  }
  const endpoint = new URL(S3_ENDPOINT);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password
    || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw new Error('Storage readiness requires an HTTPS origin without a path, credentials, query or fragment');
  }
  if (S3_BUCKET.includes('/') || S3_HEALTHCHECK_KEY.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid readiness bucket or object key');
  }
  const days = Number(process.env.STORAGE_CERT_MIN_DAYS ?? '30');
  if (!Number.isSafeInteger(days) || days < 0 || days > 3650) {
    throw new Error('STORAGE_CERT_MIN_DAYS must be an integer between 0 and 3650');
  }
  await checkEndpointCertificate(endpoint, days);
  const client = new S3Client({
    endpoint: endpoint.href,
    region: S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
    maxAttempts: 1,
  });
  try {
    await client.send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: S3_HEALTHCHECK_KEY }), {
      abortSignal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    const status = typeof error === 'object' && error !== null && '$metadata' in error
      && typeof error.$metadata === 'object' && error.$metadata !== null && 'httpStatusCode' in error.$metadata
      ? error.$metadata.httpStatusCode : undefined;
    throw new Error(`Authenticated storage object check failed${typeof status === 'number' ? ` (HTTP ${status})` : ''}`);
  } finally {
    client.destroy();
  }

  const path = [S3_BUCKET, ...S3_HEALTHCHECK_KEY.split('/')].map(encodeURIComponent).join('/');
  for (const method of ['HEAD', 'GET'] as const) {
    const response = await fetch(new URL(`/${path}`, endpoint), {
      method, headers: method === 'GET' ? { Range: 'bytes=0-0' } : undefined,
      signal: AbortSignal.timeout(10_000), redirect: 'error',
    });
    await response.body?.cancel();
    if (response.status !== 403) {
      throw new Error(`Anonymous storage ${method} check returned HTTP ${response.status}, expected 403`);
    }
  }
  console.log('Storage readiness passed: trusted TLS, certificate expiry, authenticated object access and anonymous denial.');
}

await main();
