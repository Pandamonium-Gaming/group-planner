import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';

test('Restic corruption rehearsal rejects non-fixture repositories before access', () => {
  const fixture = `restic-${'a'.repeat(32)}-history`;
  const cases = [
    { endpoint: 'http://192.0.2.1:3900', repository: `s3:http://192.0.2.1:3900/backup-fixtures/${fixture}` },
    { endpoint: 'http://127.0.0.1:3900', repository: `s3:http://127.0.0.1:3901/backup-fixtures/${fixture}` },
    { endpoint: 'http://127.0.0.1:3900', repository: `s3:http://127.0.0.1:3900/backup-fixtures/${fixture}-other` },
  ];
  for (const { endpoint, repository } of cases) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts', 'rehearse-restic-corruption.mts')], {
      env: {
        ...process.env, S3_ENDPOINT: endpoint, S3_REGION: 'garage',
        S3_ACCESS_KEY: 'synthetic', S3_SECRET_KEY: 'synthetic',
        RESTIC_REPOSITORY: repository, GP_RESTIC_REHEARSAL_BINARY: process.execPath,
      },
      encoding: 'utf8', windowsHide: true,
    });
    if (result.error) throw result.error;
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /requires its unique loopback fixture repository/);
  }
});
