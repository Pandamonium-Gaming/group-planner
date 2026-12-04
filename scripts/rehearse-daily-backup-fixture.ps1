$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location (Split-Path -Parent $PSScriptRoot)

$binary = $env:GP_RESTIC_REHEARSAL_BINARY
$endpoint = [uri]$env:S3_ENDPOINT
$root = $env:GP_DAILY_FIXTURE_ROOT
if (-not $binary -or -not (Test-Path -LiteralPath $binary -PathType Leaf) -or
    -not $root -or -not $env:S3_ACCESS_KEY -or -not $env:S3_SECRET_KEY -or
    -not $env:GP_RESTIC_READ_ONLY_ACCESS_KEY -or -not $env:GP_RESTIC_READ_ONLY_SECRET_KEY -or
    $endpoint.Scheme -ne 'http' -or $endpoint.Host -notin @('127.0.0.1', 'localhost') -or
    $endpoint.UserInfo -or $endpoint.AbsolutePath -ne '/' -or $endpoint.Query -or $endpoint.Fragment -or
    $env:S3_REGION -ne 'garage') {
    throw 'Daily backup rehearsal requires local disposable fixtures.'
}
$root = (Resolve-Path -LiteralPath $root).Path
if ((Split-Path -Leaf $root) -notmatch '^group-planner-recovery-[a-f0-9]{32}$' -or
    (Split-Path -Parent $root) -ne [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\')) {
    throw 'Daily backup rehearsal requires a disposable recovery directory.'
}

$saved = @{}
$variables = @('GP_DAILY_FIXTURE_REPOSITORY', 'GP_DAILY_FIXTURE_PASSWORD', 'GP_DAILY_FIXTURE_ACCESS_KEY', 'GP_DAILY_FIXTURE_SECRET_KEY')
foreach ($variable in @(Get-ChildItem Env:)) {
    if ($variable.Name -match '^(RESTIC_|AWS_)' -or $variable.Name -in $variables) {
        $saved[$variable.Name] = $variable.Value
        Remove-Item -LiteralPath "Env:\$($variable.Name)"
    }
}
try {
    $env:GP_DAILY_FIXTURE_REPOSITORY = "s3:$($endpoint.AbsoluteUri.TrimEnd('/'))/backup-fixtures/daily-$([guid]::NewGuid().ToString('N'))"
    $env:GP_DAILY_FIXTURE_PASSWORD = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $env:GP_DAILY_FIXTURE_ACCESS_KEY = $env:S3_ACCESS_KEY
    $env:GP_DAILY_FIXTURE_SECRET_KEY = $env:S3_SECRET_KEY
    $env:RESTIC_REPOSITORY = $env:GP_DAILY_FIXTURE_REPOSITORY
    $env:RESTIC_PASSWORD = $env:GP_DAILY_FIXTURE_PASSWORD
    $env:AWS_ACCESS_KEY_ID = $env:S3_ACCESS_KEY
    $env:AWS_SECRET_ACCESS_KEY = $env:S3_SECRET_KEY
    $env:AWS_DEFAULT_REGION = 'garage'
    & $binary --no-cache init
    if ($LASTEXITCODE -ne 0) { throw 'Daily fixture repository initialization failed.' }
    & node --import tsx scripts\rehearse-daily-backup.mts
    if ($LASTEXITCODE -ne 0) { throw 'First daily fixture backup failed.' }
    $markerPath = Join-Path $root 'daily-last-success.json'
    $first = [System.IO.File]::ReadAllBytes($markerPath)
    $firstMarker = [System.Text.Encoding]::UTF8.GetString($first) | ConvertFrom-Json

    $env:GP_DAILY_FIXTURE_ACCESS_KEY = $env:GP_RESTIC_READ_ONLY_ACCESS_KEY
    $env:GP_DAILY_FIXTURE_SECRET_KEY = $env:GP_RESTIC_READ_ONLY_SECRET_KEY
    $denied = @(& node --import tsx scripts\rehearse-daily-backup.mts 2>&1)
    if ($LASTEXITCODE -eq 0 -or ($denied -join "`n") -notmatch 'Restic fixture upload failed') {
        throw "Daily fixture upload did not fail as expected: $($denied -join "`n")"
    }
    if ([Convert]::ToHexString($first) -ne [Convert]::ToHexString([System.IO.File]::ReadAllBytes($markerPath))) {
        throw 'Failed daily fixture upload changed the last-success marker.'
    }
    $env:GP_DAILY_FIXTURE_ACCESS_KEY = $env:S3_ACCESS_KEY
    $env:GP_DAILY_FIXTURE_SECRET_KEY = $env:S3_SECRET_KEY
    & node --import tsx scripts\rehearse-restic-corruption.mts daily
    if ($LASTEXITCODE -ne 0) { throw 'Daily fixture verification-failure test failed.' }

    & node --import tsx scripts\rehearse-daily-backup.mts
    if ($LASTEXITCODE -ne 0) { throw 'Second daily fixture backup failed.' }
    $second = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
    if ($second.snapshotId -eq $firstMarker.snapshotId -or
        $second.snapshotId -notmatch '^[a-f0-9]{8,64}$' -or -not $second.snapshotPath) {
        throw 'Daily fixture did not publish a new verified snapshot.'
    }
    $target = Join-Path $root 'daily-recovered'
    & $binary --no-cache restore "$($second.snapshotId):$($second.snapshotPath)" --target $target --verify
    if ($LASTEXITCODE -ne 0) { throw 'Verified daily fixture snapshot restore failed.' }
    $restoredManifest = Get-Content -LiteralPath (Join-Path $target 'manifest.json') -Raw | ConvertFrom-Json
    if ($second.capturedAt -ne $restoredManifest.capturedAt -or
        [datetimeoffset]$second.capturedAt -ge [datetimeoffset]$restoredManifest.completedAt) {
        throw 'Daily fixture marker does not use the snapshot transaction time.'
    }
    Write-Output 'Repeated daily fixture backups, upload and verification failures, and exact-snapshot recovery passed.'
} finally {
    foreach ($variable in @(Get-ChildItem Env:)) {
        if ($variable.Name -match '^(RESTIC_|AWS_)' -or $variable.Name -in $variables) {
            Remove-Item -LiteralPath "Env:\$($variable.Name)"
        }
    }
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
}
