$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location (Split-Path -Parent $PSScriptRoot)

$context = (& docker context show).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Cannot determine Docker context.' }
$hostEndpoint = (& docker context inspect $context --format '{{.Endpoints.docker.Host}}').Trim()
if ($LASTEXITCODE -ne 0 -or $hostEndpoint -ne 'npipe:////./pipe/dockerDesktopLinuxEngine') {
    throw 'This disposable rehearsal requires the local Docker Desktop Linux engine.'
}
foreach ($tool in @('docker', 'node', 'yarn', 'psql', 'pg_dump', 'pg_dumpall', 'pg_restore')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Required tool missing: $tool" }
}
if ($env:GP_R2_REHEARSAL -and ($env:GP_R2_REHEARSAL -ne '1' -or
    -not $env:GP_RESTIC_REHEARSAL_BINARY -or -not $env:GP_R2_TEST_ACCOUNT_ID -or
    -not $env:GP_R2_TEST_BUCKET -or -not $env:GP_R2_TEST_ACCESS_KEY -or -not $env:GP_R2_TEST_SECRET_KEY)) {
    throw 'R2 rehearsal requires explicit test bucket credentials and the Restic binary.'
}

$id = [guid]::NewGuid().ToString('N')
$directory = Join-Path ([System.IO.Path]::GetTempPath()) "group-planner-recovery-$id"
$createdDirectory = $false
$containers = [System.Collections.Generic.List[string]]::new()
$garageImage = 'dxflrs/garage:v2.3.0@sha256:866bd13ed2038ba7e7190e840482bc27234c4afaf77be8cfa439ae088c1e4690'
$postgresImage = 'postgres:17@sha256:0027bef26712baaee437a4ea48fdf3d2d2e2bc5f0d81615374408ca320f3c7e3'
$helperImage = 'alpine:latest@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf'
$password = 'synthetic-recovery-fixture'
$rpcSecret = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$metricsToken = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$config = Join-Path $PSScriptRoot '..\docker\garage\garage.toml'
$config = (Resolve-Path -LiteralPath $config).Path
$modifiedEnvironment = @(
    'APP_DATABASE_URL', 'S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY',
    'GP_RECOVERY_FIXTURE_PATH', 'GP_ONLINE_BACKUP_DIRECTORY', 'GP_DECRYPTED_BACKUP_DIRECTORY', 'GP_RESTIC_RESTORED_DIRECTORY',
    'GP_RESTIC_READ_ONLY_ACCESS_KEY', 'GP_RESTIC_READ_ONLY_SECRET_KEY', 'GP_DAILY_FIXTURE_ROOT', 'GP_STANDALONE_TEST_DATABASE_URL', 'GP_GARAGE_TESTS',
    'BACKUP_DIRECTORY', 'BACKUP_CAPACITY_PATH', 'BACKUP_MAX_AGE_SECONDS', 'BACKUP_MIN_FREE_BYTES',
    'GARAGE_METRICS_URL', 'GARAGE_METRICS_TOKEN', 'GARAGE_MIN_DATA_FREE_BYTES', 'GARAGE_MIN_META_FREE_BYTES'
)
$previousEnvironment = @{}
foreach ($variable in @(Get-ChildItem Env:)) {
    if ($variable.Name -match '^PG' -or $variable.Name -in $modifiedEnvironment) {
        $previousEnvironment[$variable.Name] = $variable.Value
    }
}

function Invoke-Docker([string[]] $Arguments) {
    & docker --context $context @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($Arguments[0])" }
}

function New-FixtureContainer([string[]] $Arguments) {
    $result = @(Invoke-Docker (@('create', '--pull', 'never', '--label', "gp-recovery-fixture=$id") + $Arguments))
    if ($result.Count -ne 1 -or $result[0] -notmatch '^[a-f0-9]{64}$') {
        throw 'Docker did not return a container ID.'
    }
    $containers.Add($result[0])
    return $result[0]
}

function Wait-Postgres([string] $Container, [string] $User) {
    for ($i = 0; $i -lt 60; $i++) {
        & docker --context $context exec $Container pg_isready -U $User *> $null
        if ($LASTEXITCODE -eq 0) { return }
        Start-Sleep -Seconds 1
    }
    throw 'Disposable PostgreSQL did not become ready.'
}

function Wait-Garage([string] $Container) {
    for ($i = 0; $i -lt 60; $i++) {
        & docker --context $context exec $Container /garage status *> $null
        if ($LASTEXITCODE -eq 0) { return }
        Start-Sleep -Seconds 1
    }
    throw 'Disposable Garage did not become ready.'
}

function Get-FixturePort([string] $Container, [string] $Port) {
    $mapping = @(Invoke-Docker @('port', $Container, $Port))
    if ($mapping.Count -ne 1 -or $mapping[0] -notmatch '^127\.0\.0\.1:(\d+)$') {
        throw 'Disposable service did not bind exclusively to loopback.'
    }
    return $Matches[1]
}

function Run-Postgres([string] $Program, [string[]] $Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed for the disposable database." }
}

try {
    $null = New-Item -ItemType Directory -Path $directory
    $createdDirectory = $true
    $fixtureConfig = Join-Path $directory 'garage.toml'
    $garageConfig = Get-Content -LiteralPath $config -Raw
    [System.IO.File]::WriteAllText($fixtureConfig, "$garageConfig`n[admin]`napi_bind_addr = `"0.0.0.0:3903`"`nmetrics_require_token = true`n")
    foreach ($image in @($garageImage, $postgresImage, $helperImage)) {
        $null = Invoke-Docker @('image', 'inspect', $image)
    }
    $garageArgs = @(
        '-p', '127.0.0.1::3900', '-p', '127.0.0.1::3903', '-e', "GARAGE_RPC_SECRET=$rpcSecret",
        '-e', "GARAGE_METRICS_TOKEN=$metricsToken",
        '--mount', "type=bind,source=$fixtureConfig,target=/etc/garage.toml,readonly",
        '-v', '/var/lib/garage/meta', '-v', '/var/lib/garage/data'
    )
    $sourceGarage = New-FixtureContainer ($garageArgs + @($garageImage, '/garage', 'server'))
    $sourceDb = New-FixtureContainer @(
        '-p', '127.0.0.1::5432', '-e', 'POSTGRES_USER=gp_source',
        '-e', "POSTGRES_PASSWORD=$password", '-e', 'POSTGRES_DB=group_planner_rehearsal_validation',
        $postgresImage
    )
    $null = Invoke-Docker @('start', $sourceGarage, $sourceDb)
    Wait-Postgres $sourceDb 'gp_source'
    $garagePort = Get-FixturePort $sourceGarage '3900/tcp'
    $metricsPort = Get-FixturePort $sourceGarage '3903/tcp'
    $sourcePort = Get-FixturePort $sourceDb '5432/tcp'
    $status = @(Invoke-Docker @('exec', $sourceGarage, '/garage', 'status')) -join "`n"
    if ($status -notmatch '(?m)^([a-f0-9]{16,64})\s') { throw 'Cannot determine disposable Garage node ID.' }
    $null = Invoke-Docker @('exec', $sourceGarage, '/garage', 'layout', 'assign', '-z', 'local', '-c', '1G', $Matches[1])
    $null = Invoke-Docker @('exec', $sourceGarage, '/garage', 'layout', 'apply', '--version', '1')
    $null = Invoke-Docker @('exec', $sourceGarage, '/garage', 'bucket', 'create', 'group-icons')
    $env:GARAGE_METRICS_URL = "http://127.0.0.1:$metricsPort/metrics"
    $env:GARAGE_METRICS_TOKEN = $metricsToken
    $env:GARAGE_MIN_DATA_FREE_BYTES = '1'
    $env:GARAGE_MIN_META_FREE_BYTES = '1'
    $anonymousMetrics = Invoke-WebRequest -Uri $env:GARAGE_METRICS_URL -SkipHttpErrorCheck -TimeoutSec 10
    if ($anonymousMetrics.StatusCode -notin @(401, 403)) { throw 'Disposable Garage metrics are anonymously accessible.' }
    & node scripts\check-garage-capacity.mts
    if ($LASTEXITCODE -ne 0) { throw 'Disposable Garage capacity check failed.' }
    $env:GARAGE_MIN_DATA_FREE_BYTES = '999999999999999999999999'
    & node scripts\check-garage-capacity.mts *> $null
    if ($LASTEXITCODE -eq 0) { throw 'Garage capacity check did not reject an impossible threshold.' }
    $env:GARAGE_MIN_DATA_FREE_BYTES = '1'
    $key = @(Invoke-Docker @('exec', $sourceGarage, '/garage', 'key', 'create', 'recovery-fixture')) -join "`n"
    if ($key -notmatch 'Key ID:\s*(\S+)') { throw 'Disposable Garage key ID missing.' }
    $env:S3_ACCESS_KEY = $Matches[1]
    if ($key -notmatch 'Secret key:\s*(\S+)') { throw 'Disposable Garage key secret missing.' }
    $env:S3_SECRET_KEY = $Matches[1]
    $null = Invoke-Docker @('exec', $sourceGarage, '/garage', 'bucket', 'allow', '--read', '--write', 'group-icons', '--key', 'recovery-fixture')

    foreach ($variable in @(Get-ChildItem Env: | Where-Object { $_.Name -match '^PG' })) {
        Remove-Item -LiteralPath "Env:\$($variable.Name)"
    }
    $env:PGPASSWORD = $password
    $env:PGSSLMODE = 'disable'
    $env:APP_DATABASE_URL = "postgresql://gp_source:${password}@127.0.0.1:$sourcePort/group_planner_rehearsal_validation"
    $env:S3_ENDPOINT = "http://127.0.0.1:$garagePort"
    $env:S3_REGION = 'garage'
    $env:S3_BUCKET = 'group-icons'
    $env:GP_RECOVERY_FIXTURE_PATH = Join-Path $directory 'fixture.json'
    $env:GP_STANDALONE_TEST_DATABASE_URL = $env:APP_DATABASE_URL
    $env:GP_GARAGE_TESTS = '1'
    Run-Postgres 'psql' @('-h', '127.0.0.1', '-p', $sourcePort, '-U', 'gp_source', '-d', 'group_planner_rehearsal_validation',
        '-q', '-v', 'ON_ERROR_STOP=1', '-f', 'prisma\migrations\20261103000100_public_baseline\migration.sql')
    & node --import tsx --test scripts\__tests__\check-adoption-schema.test.mts
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic baseline comparison failed.' }
    & yarn exec prisma migrate resolve --applied 20261103000100_public_baseline
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic baseline adoption failed.' }
    & yarn exec prisma migrate deploy
    if ($LASTEXITCODE -ne 0) { throw 'Disposable migration failed.' }
    & node --import tsx --test scripts\__tests__\icon-transfer-garage.test.mts
    if ($LASTEXITCODE -ne 0) { throw 'Disposable icon migration failed.' }
    Run-Postgres 'psql' @('-h', '127.0.0.1', '-p', $sourcePort, '-U', 'gp_source', '-d', 'group_planner_rehearsal_validation',
        '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE ROLE fixture_backup_reader NOLOGIN; CREATE ROLE fixture_backup_member NOLOGIN; GRANT fixture_backup_reader TO fixture_backup_member; GRANT SELECT ON public.users TO fixture_backup_reader;')
    & node --import tsx scripts\rehearse-garage-fixture.mts seed
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic fixture creation failed.' }

    # No fixture writers run while the database is dumped and Garage is stopped.
    $null = Invoke-Docker @('stop', $sourceGarage)
    $globals = Join-Path $directory 'globals.sql'
    $databaseDump = Join-Path $directory 'database.dump'
    $garageArchive = Join-Path $directory 'garage.tar'
    Run-Postgres 'pg_dumpall' @('-h', '127.0.0.1', '-p', $sourcePort, '-U', 'gp_source', '--globals-only', '--no-role-passwords', '-f', $globals)
    Run-Postgres 'pg_dump' @('-h', '127.0.0.1', '-p', $sourcePort, '-U', 'gp_source', '-d', 'group_planner_rehearsal_validation',
        '--format=custom', '--file', $databaseDump)
    $archiveHelper = New-FixtureContainer @('--network', 'none', '--volumes-from', "${sourceGarage}:ro",
        $helperImage, 'tar', '-C', '/var/lib/garage', '-cf', '/tmp/garage.tar', 'meta', 'data')
    $null = Invoke-Docker @('start', '--attach', $archiveHelper)
    $null = Invoke-Docker @('cp', "${archiveHelper}:/tmp/garage.tar", $garageArchive)
    $backupFiles = @($globals, $databaseDump, $garageArchive, $env:GP_RECOVERY_FIXTURE_PATH)
    $files = foreach ($file in $backupFiles) {
        [ordered]@{
            name = [System.IO.Path]::GetFileName($file)
            bytes = (Get-Item -LiteralPath $file).Length
            sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
        }
    }
    [ordered]@{ format = 1; completedAt = [DateTime]::UtcNow.ToString('O'); files = @($files) } |
        ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $directory 'manifest.json') -Encoding utf8NoBOM
    $env:BACKUP_DIRECTORY = $directory
    $env:BACKUP_CAPACITY_PATH = $directory
    $env:BACKUP_MAX_AGE_SECONDS = '3600'
    $env:BACKUP_MIN_FREE_BYTES = '1'
    & node scripts\check-backup-readiness.mts
    if ($LASTEXITCODE -ne 0) { throw 'Backup integrity or capacity check failed.' }

    $restoreDb = New-FixtureContainer @('-p', '127.0.0.1::5432', '-e', 'POSTGRES_USER=gp_source',
        '-e', "POSTGRES_PASSWORD=$password", '-e', 'POSTGRES_DB=postgres', $postgresImage)
    $restoreGarage = New-FixtureContainer ($garageArgs + @($garageImage, '/garage', 'server'))
    $restoreHelper = New-FixtureContainer @('--network', 'none', '--volumes-from', $restoreGarage,
        $helperImage, 'tar', '-C', '/var/lib/garage', '-xf', '/tmp/garage.tar')
    $null = Invoke-Docker @('cp', $garageArchive, "${restoreHelper}:/tmp/garage.tar")
    $null = Invoke-Docker @('start', '--attach', $restoreHelper)
    $null = Invoke-Docker @('start', $restoreDb, $restoreGarage)
    Wait-Postgres $restoreDb 'gp_source'
    $restorePort = Get-FixturePort $restoreDb '5432/tcp'
    $restoreGaragePort = Get-FixturePort $restoreGarage '3900/tcp'
    $globalsText = Get-Content -LiteralPath $globals -Raw
    $bootstrapStatement = '(?m)^CREATE ROLE gp_source;\r?$'
    if ([regex]::Matches($globalsText, $bootstrapStatement).Count -ne 1) {
        throw 'Synthetic globals dump has an unexpected bootstrap role statement.'
    }
    $restoreGlobals = Join-Path $directory 'restore-globals.sql'
    [System.IO.File]::WriteAllText($restoreGlobals, [regex]::Replace($globalsText, $bootstrapStatement, '-- Fixture bootstrap role already exists.'))
    Run-Postgres 'psql' @('-h', '127.0.0.1', '-p', $restorePort, '-U', 'gp_source', '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-f', $restoreGlobals)
    Run-Postgres 'psql' @('-h', '127.0.0.1', '-p', $restorePort, '-U', 'gp_source', '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE group_planner_rehearsal_validation OWNER gp_source;')
    Run-Postgres 'pg_restore' @('-h', '127.0.0.1', '-p', $restorePort, '-U', 'gp_source',
        '-d', 'group_planner_rehearsal_validation', '--exit-on-error', $databaseDump)
    $env:APP_DATABASE_URL = "postgresql://gp_source:${password}@127.0.0.1:$restorePort/group_planner_rehearsal_validation"
    $env:S3_ENDPOINT = "http://127.0.0.1:$restoreGaragePort"
    & node --import tsx scripts\rehearse-garage-fixture.mts verify
    if ($LASTEXITCODE -ne 0) { throw 'Isolated recovery verification failed.' }
    $env:GP_STANDALONE_TEST_DATABASE_URL = $env:APP_DATABASE_URL
    $env:GP_GARAGE_TESTS = '1'
    & node --import tsx --test --test-concurrency=1 scripts\__tests__\check-adoption-schema.test.mts scripts\__tests__\garage-storage.test.mts scripts\__tests__\garage-icon-service.test.mts
    if ($LASTEXITCODE -ne 0) { throw 'Restored destination tests failed.' }

    $null = Invoke-Docker @('start', $sourceGarage)
    Wait-Garage $sourceGarage
    $garagePort = Get-FixturePort $sourceGarage '3900/tcp'
    $env:APP_DATABASE_URL = "postgresql://gp_source:${password}@127.0.0.1:$sourcePort/group_planner_rehearsal_validation"
    $env:S3_ENDPOINT = "http://127.0.0.1:$garagePort"
    $null = Invoke-Docker @('exec', $sourceGarage, '/garage', 'bucket', 'create', 'backup-fixtures')
    $null = Invoke-Docker @('exec', $sourceGarage, '/garage', 'bucket', 'allow', '--read', '--write', 'backup-fixtures', '--key', 'recovery-fixture')
    if ($env:GP_RESTIC_REHEARSAL_BINARY) {
        $readOnlyKey = @(Invoke-Docker @('exec', $sourceGarage, '/garage', 'key', 'create', 'restic-read-only-fixture')) -join "`n"
        if ($readOnlyKey -notmatch 'Key ID:\s*(\S+)') { throw 'Restic read-only fixture key ID missing.' }
        $env:GP_RESTIC_READ_ONLY_ACCESS_KEY = $Matches[1]
        if ($readOnlyKey -notmatch 'Secret key:\s*(\S+)') { throw 'Restic read-only fixture key secret missing.' }
        $env:GP_RESTIC_READ_ONLY_SECRET_KEY = $Matches[1]
        $null = Invoke-Docker @('exec', $sourceGarage, '/garage', 'bucket', 'allow', '--read', 'backup-fixtures', '--key', 'restic-read-only-fixture')
        $env:GP_DAILY_FIXTURE_ROOT = $directory
        & .\scripts\rehearse-daily-backup-fixture.ps1
    }
    $env:GP_ONLINE_BACKUP_DIRECTORY = Join-Path $directory 'online'
    & node --import tsx scripts\rehearse-online-garage-fixture.mts exercise
    if ($LASTEXITCODE -ne 0) { throw 'Online snapshot backup failed.' }
    $env:BACKUP_DIRECTORY = $env:GP_ONLINE_BACKUP_DIRECTORY
    & node scripts\check-backup-readiness.mts
    if ($LASTEXITCODE -ne 0) { throw 'Online snapshot integrity check failed.' }
    $snapshotDirectory = $env:GP_ONLINE_BACKUP_DIRECTORY
    $env:GP_ONLINE_BACKUP_DIRECTORY = Join-Path $directory 'online-export'
    & node --import tsx scripts\rehearse-online-garage-fixture.mts export
    if ($LASTEXITCODE -ne 0) { throw 'Local online snapshot export failed.' }
    $env:BACKUP_DIRECTORY = $env:GP_ONLINE_BACKUP_DIRECTORY
    & node scripts\check-backup-readiness.mts
    if ($LASTEXITCODE -ne 0) { throw 'Local online export integrity check failed.' }
    $env:GP_ONLINE_BACKUP_DIRECTORY = $snapshotDirectory
    $env:BACKUP_DIRECTORY = $snapshotDirectory
    $env:GP_DECRYPTED_BACKUP_DIRECTORY = Join-Path $directory 'decrypted'
    & node --import tsx scripts\rehearse-encrypted-backup.mts
    if ($LASTEXITCODE -ne 0) { throw 'Encrypted backup transport rehearsal failed.' }
    $env:GP_ONLINE_BACKUP_DIRECTORY = $env:GP_DECRYPTED_BACKUP_DIRECTORY
    $env:BACKUP_DIRECTORY = $env:GP_DECRYPTED_BACKUP_DIRECTORY
    if ($env:GP_RESTIC_REHEARSAL_BINARY) {
        $env:GP_ONLINE_BACKUP_DIRECTORY = $snapshotDirectory
        $env:GP_RESTIC_RESTORED_DIRECTORY = Join-Path $directory 'restic-restored'
        & .\scripts\rehearse-restic-fixture.ps1
        $env:GP_ONLINE_BACKUP_DIRECTORY = Join-Path $directory 'daily-recovered'
        $env:BACKUP_DIRECTORY = $env:GP_ONLINE_BACKUP_DIRECTORY
        if ($env:GP_R2_REHEARSAL -eq '1') {
            $r2RecoveryFixture = Join-Path $directory 'r2-source-fixture.json'
            & node --import tsx scripts\rehearse-garage-fixture.mts capture $r2RecoveryFixture
            if ($LASTEXITCODE -ne 0) { throw 'Post-replacement R2 source fixture capture failed.' }
            & node --import tsx scripts\rehearse-r2-backup-fixture.mts
            if ($LASTEXITCODE -ne 0) { throw 'Synthetic R2 backup and recovery failed.' }
            $env:GP_ONLINE_BACKUP_DIRECTORY = Join-Path $directory 'r2-daily-recovered'
            $env:BACKUP_DIRECTORY = $env:GP_ONLINE_BACKUP_DIRECTORY
            $env:GP_RECOVERY_FIXTURE_PATH = $r2RecoveryFixture
        }
    }

    $onlineDb = New-FixtureContainer @('-p', '127.0.0.1::5432', '-e', 'POSTGRES_USER=gp_source',
        '-e', "POSTGRES_PASSWORD=$password", '-e', 'POSTGRES_DB=postgres', $postgresImage)
    $onlineGarage = New-FixtureContainer ($garageArgs + @($garageImage, '/garage', 'server'))
    $null = Invoke-Docker @('start', $onlineDb, $onlineGarage)
    Wait-Postgres $onlineDb 'gp_source'
    Wait-Garage $onlineGarage
    $onlineDbPort = Get-FixturePort $onlineDb '5432/tcp'
    $onlineGaragePort = Get-FixturePort $onlineGarage '3900/tcp'
    $onlineStatus = @(Invoke-Docker @('exec', $onlineGarage, '/garage', 'status')) -join "`n"
    if ($onlineStatus -notmatch '(?m)^([a-f0-9]{16,64})\s') { throw 'Cannot determine restored Garage node ID.' }
    $null = Invoke-Docker @('exec', $onlineGarage, '/garage', 'layout', 'assign', '-z', 'local', '-c', '1G', $Matches[1])
    $null = Invoke-Docker @('exec', $onlineGarage, '/garage', 'layout', 'apply', '--version', '1')
    $null = Invoke-Docker @('exec', $onlineGarage, '/garage', 'bucket', 'create', 'group-icons')
    $onlineKey = @(Invoke-Docker @('exec', $onlineGarage, '/garage', 'key', 'create', 'online-restore-fixture')) -join "`n"
    if ($onlineKey -notmatch 'Key ID:\s*(\S+)') { throw 'Restored Garage key ID missing.' }
    $env:S3_ACCESS_KEY = $Matches[1]
    if ($onlineKey -notmatch 'Secret key:\s*(\S+)') { throw 'Restored Garage key secret missing.' }
    $env:S3_SECRET_KEY = $Matches[1]
    $null = Invoke-Docker @('exec', $onlineGarage, '/garage', 'bucket', 'allow', '--read', '--write', 'group-icons', '--key', 'online-restore-fixture')
    $onlineGlobals = Join-Path $env:GP_ONLINE_BACKUP_DIRECTORY 'globals.sql'
    $onlineGlobalsText = Get-Content -LiteralPath $onlineGlobals -Raw
    if ([regex]::Matches($onlineGlobalsText, $bootstrapStatement).Count -ne 1) {
        throw 'Online fixture globals have an unexpected bootstrap role statement.'
    }
    $onlineRestoreGlobals = Join-Path $directory 'online-restore-globals.sql'
    [System.IO.File]::WriteAllText($onlineRestoreGlobals, [regex]::Replace($onlineGlobalsText, $bootstrapStatement, '-- Fixture bootstrap role already exists.'))
    Run-Postgres 'psql' @('-h', '127.0.0.1', '-p', $onlineDbPort, '-U', 'gp_source', '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-f', $onlineRestoreGlobals)
    Run-Postgres 'psql' @('-h', '127.0.0.1', '-p', $onlineDbPort, '-U', 'gp_source', '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE DATABASE group_planner_rehearsal_validation OWNER gp_source;')
    Run-Postgres 'pg_restore' @('-h', '127.0.0.1', '-p', $onlineDbPort, '-U', 'gp_source',
        '-d', 'group_planner_rehearsal_validation', '--single-transaction', '--exit-on-error',
        (Join-Path $env:GP_ONLINE_BACKUP_DIRECTORY 'database.dump'))
    $env:APP_DATABASE_URL = "postgresql://gp_source:${password}@127.0.0.1:$onlineDbPort/group_planner_rehearsal_validation"
    $env:S3_ENDPOINT = "http://127.0.0.1:$onlineGaragePort"
    & node --import tsx --test scripts\__tests__\online-backup-privacy.test.mts
    if ($LASTEXITCODE -ne 0) { throw 'Online restore privacy refusal test failed.' }
    & node --import tsx scripts\rehearse-online-garage-fixture.mts restore
    if ($LASTEXITCODE -ne 0) { throw 'Online snapshot icon restore failed.' }
    & node --import tsx scripts\rehearse-garage-fixture.mts verify
    if ($LASTEXITCODE -ne 0) { throw 'Online snapshot database or icon verification failed.' }
    Write-Output 'Disposable online PostgreSQL and Garage recovery rehearsal passed without stopping the source.'
    Write-Output 'Disposable PostgreSQL and Garage recovery rehearsal passed.'
} finally {
    $cleanupFailed = $false
    foreach ($container in $containers) {
        & docker --context $context rm -f -v $container | Out-Null
        if ($LASTEXITCODE -ne 0) { $cleanupFailed = $true; Write-Warning "Unable to remove created container $container" }
    }
    if (-not $cleanupFailed -and $createdDirectory) {
        try { Remove-Item -LiteralPath $directory -Recurse -Force }
        catch { $cleanupFailed = $true; Write-Warning "Unable to remove rehearsal directory $directory" }
    }
    foreach ($variable in @(Get-ChildItem Env:)) {
        if ($variable.Name -match '^PG' -or $variable.Name -in $modifiedEnvironment) {
            Remove-Item -LiteralPath "Env:\$($variable.Name)"
        }
    }
    foreach ($name in $previousEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
    }
    if ($cleanupFailed) { throw "Fixture cleanup failed; inspect the rehearsal directory $directory." }
}
