function positiveBytes(name: string) {
  const value = process.env[name];
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error(`${name} must be a positive integer`);
  return BigInt(value);
}

async function main() {
  const endpointValue = process.env.GARAGE_METRICS_URL;
  const token = process.env.GARAGE_METRICS_TOKEN;
  if (!endpointValue || !token) throw new Error('Garage metrics URL and token are required');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Disabling TLS verification is not permitted');
  const endpoint = new URL(endpointValue);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  if ((!local && endpoint.protocol !== 'https:') || (local && !['http:', 'https:'].includes(endpoint.protocol))
    || endpoint.username || endpoint.password || endpoint.pathname !== '/metrics' || endpoint.search || endpoint.hash) {
    throw new Error('Garage metrics require a local HTTP or HTTPS /metrics URL');
  }
  const minimum = {
    data: positiveBytes('GARAGE_MIN_DATA_FREE_BYTES'),
    metadata: positiveBytes('GARAGE_MIN_META_FREE_BYTES'),
  };
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error(`Garage metrics request failed (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 1024 * 1024) {
      await reader.cancel();
      throw new Error('Garage metrics response exceeds 1 MB');
    }
    chunks.push(value);
  }
  const values = new Map<string, number>();
  const text = Buffer.concat(chunks).toString('utf8');
  for (const line of text.split('\n')) {
    const match = /^garage_local_disk_avail\{([^}]*)\}\s+(\S+)(?:\s+\d+)?\s*$/.exec(line);
    if (!match) continue;
    const volume = /(?:^|,)\s*volume="(data|metadata)"\s*(?:,|$)/.exec(match[1])?.[1];
    if (!volume) continue;
    const value = Number(match[2]);
    if (!Number.isSafeInteger(value) || value < 0 || values.has(volume)) {
      throw new Error(`Invalid or duplicate Garage ${volume} capacity metric`);
    }
    values.set(volume, value);
  }
  for (const volume of ['data', 'metadata'] as const) {
    const value = values.get(volume);
    if (value === undefined) throw new Error(`Missing Garage ${volume} capacity metric`);
    if (BigInt(value) < minimum[volume]) throw new Error(`Garage ${volume} free capacity is below the configured minimum`);
  }
  console.log(`Garage capacity passed: data ${values.get('data')} bytes, metadata ${values.get('metadata')} bytes free.`);
}

await main();
