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
$previousTimeZone = [Environment]::GetEnvironmentVariable('TZ', 'Process')
$variables = @('GP_DAILY_FIXTURE_REPOSITORY', 'GP_DAILY_FIXTURE_PASSWORD', 'GP_DAILY_FIXTURE_ACCESS_KEY', 'GP_DAILY_FIXTURE_SECRET_KEY',
    'GP_DAILY_FIXTURE_REJECT_MARKER', 'GP_DAILY_FIXTURE_REJECT_RETENTION_DATA')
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
    $missingMarker = @(& node --import tsx scripts\rehearse-daily-backup.mts recover 2>&1)
    if ($LASTEXITCODE -eq 0 -or ($missingMarker -join "`n") -notmatch 'No fixture recovery marker is available' -or
        (Test-Path -LiteralPath (Join-Path $root 'daily-recovered'))) {
        throw "Daily fixture recovery did not reject a missing marker: $($missingMarker -join "`n")"
    }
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

    $env:GP_DAILY_FIXTURE_REJECT_MARKER = '1'
    $deniedMarker = @(& node --import tsx scripts\rehearse-daily-backup.mts 2>&1)
    Remove-Item Env:\GP_DAILY_FIXTURE_REJECT_MARKER
    if ($LASTEXITCODE -eq 0 -or ($deniedMarker -join "`n") -notmatch 'Restic fixture marker publication failed') {
        throw "Daily fixture marker publication did not fail as expected: $($deniedMarker -join "`n")"
    }
    if ([Convert]::ToHexString($first) -ne [Convert]::ToHexString([System.IO.File]::ReadAllBytes($markerPath))) {
        throw 'Failed daily fixture marker publication changed the last-success marker.'
    }

    & node --import tsx scripts\rehearse-daily-backup.mts
    if ($LASTEXITCODE -ne 0) { throw 'Second daily fixture backup failed.' }
    $second = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
    if ($second.snapshotId -eq $firstMarker.snapshotId -or
        $second.snapshotId -notmatch '^[a-f0-9]{8,64}$' -or -not $second.snapshotPath) {
        throw 'Daily fixture did not publish a new verified snapshot.'
    }
    $snapshotJson = & $binary --no-cache snapshots --json --tag gp-verified-marker
    if ($LASTEXITCODE -ne 0) { throw 'Daily fixture marker listing failed.' }
    $markers = @($snapshotJson | ConvertFrom-Json)
    if ($markers.Count -ne 2 -or @($markers | Where-Object { 'gp-recovery-anchor' -notin $_.tags }).Count -ne 0) {
        throw 'Daily fixture did not retain both verified marker snapshots.'
    }
    $unmarkedDirectory = Join-Path $root 'unmarked-retention-fixture'
    $null = New-Item -ItemType Directory -Path $unmarkedDirectory
    [System.IO.File]::WriteAllText((Join-Path $unmarkedDirectory 'data.txt'), 'unmarked synthetic fixture')
    $unmarkedOutput = @(& $binary --no-cache backup --json $unmarkedDirectory)
    if ($LASTEXITCODE -ne 0) { throw 'Unmarked retention fixture backup failed.' }
    $unmarkedSummary = @($unmarkedOutput | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
    if ($unmarkedSummary.Count -ne 1 -or $unmarkedSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
        throw 'Unmarked retention fixture snapshot ID missing.'
    }
    $planOutput = @(& node --import tsx scripts\rehearse-daily-backup.mts plan-retention)
    if ($LASTEXITCODE -ne 0) { throw 'Daily fixture retention planning failed.' }
    $plan = $planOutput | ConvertFrom-Json
    if (@($plan.markerSnapshotIds).Count -ne 0 -or @($plan.dataSnapshotIds).Count -ne 0) {
        throw 'Daily fixture retention plan would remove a recent verified pair.'
    }
    Remove-Item -LiteralPath $unmarkedDirectory -Recurse
    $invalidMarkerSource = Join-Path $root 'invalid-marker-fixture'
    $null = New-Item -ItemType Directory -Path $invalidMarkerSource
    [System.IO.File]::WriteAllText((Join-Path $invalidMarkerSource 'verified.json'), '{}')
    $future = (Get-Date).AddMinutes(1).ToString('yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture)
    $invalidOutput = @(& $binary --no-cache backup --json --time $future --tag gp-verified-marker $invalidMarkerSource)
    if ($LASTEXITCODE -ne 0) { throw 'Invalid fixture marker publication failed.' }
    $invalidSummary = @($invalidOutput | ForEach-Object { $_ | ConvertFrom-Json } |
        Where-Object { $_.message_type -eq 'summary' })
    if ($invalidSummary.Count -ne 1 -or $invalidSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
        throw 'Invalid fixture marker snapshot ID missing.'
    }
    $invalidRecovery = @(& node --import tsx scripts\rehearse-daily-backup.mts recover 2>&1)
    if ($LASTEXITCODE -eq 0 -or ($invalidRecovery -join "`n") -notmatch 'Invalid fixture recovery marker') {
        throw "Daily fixture recovery did not reject the newest invalid marker: $($invalidRecovery -join "`n")"
    }
    $invalidPlan = @(& node --import tsx scripts\rehearse-daily-backup.mts plan-retention 2>&1)
    if ($LASTEXITCODE -eq 0 -or ($invalidPlan -join "`n") -notmatch 'Invalid fixture recovery marker') {
        throw "Daily fixture retention planner accepted an invalid marker: $($invalidPlan -join "`n")"
    }
    $beforeInvalidPrune = @((& $binary --no-cache snapshots --json) | ConvertFrom-Json | ForEach-Object { $_.id } | Sort-Object)
    if ($LASTEXITCODE -ne 0) { throw 'Fixture snapshot listing before rejected prune failed.' }
    $invalidPrune = @(& node --import tsx scripts\rehearse-daily-backup.mts prune-retention 2>&1)
    if ($LASTEXITCODE -eq 0 -or ($invalidPrune -join "`n") -notmatch 'Invalid fixture recovery marker') {
        throw "Daily fixture prune accepted an invalid marker: $($invalidPrune -join "`n")"
    }
    $afterInvalidPrune = @((& $binary --no-cache snapshots --json) | ConvertFrom-Json | ForEach-Object { $_.id } | Sort-Object)
    if ($LASTEXITCODE -ne 0 -or ($beforeInvalidPrune -join ',') -ne ($afterInvalidPrune -join ',')) {
        throw 'Rejected fixture prune changed the repository snapshots.'
    }
    & $binary --no-cache forget $invalidSummary[0].snapshot_id
    if ($LASTEXITCODE -ne 0) { throw 'Failed to remove invalid fixture marker snapshot.' }
    Remove-Item -LiteralPath (Join-Path $root 'daily-recovered'), (Join-Path $root 'daily-recovered-marker') -Recurse

    $missingDataMarker = @{
        format = 1
        snapshotId = 'f' * 64
        snapshotPath = '/missing-fixture-snapshot'
        capturedAt = $second.capturedAt
        verifiedAt = $second.verifiedAt
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText((Join-Path $invalidMarkerSource 'verified.json'), $missingDataMarker)
    $missingDataOutput = @(& $binary --no-cache backup --json --time $future --tag gp-verified-marker $invalidMarkerSource)
    if ($LASTEXITCODE -ne 0) { throw 'Missing-data fixture marker publication failed.' }
    $missingDataSummary = @($missingDataOutput | ForEach-Object { $_ | ConvertFrom-Json } |
        Where-Object { $_.message_type -eq 'summary' })
    if ($missingDataSummary.Count -ne 1 -or $missingDataSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
        throw 'Missing-data fixture marker snapshot ID missing.'
    }
    $missingDataRecovery = @(& node --import tsx scripts\rehearse-daily-backup.mts recover 2>&1)
    if ($LASTEXITCODE -eq 0 -or ($missingDataRecovery -join "`n") -notmatch 'Restic fixture data recovery failed') {
        throw "Daily fixture recovery did not reject missing marked data: $($missingDataRecovery -join "`n")"
    }
    & $binary --no-cache forget $missingDataSummary[0].snapshot_id
    if ($LASTEXITCODE -ne 0) { throw 'Failed to remove missing-data fixture marker snapshot.' }
    Remove-Item -LiteralPath (Join-Path $root 'daily-recovered'), (Join-Path $root 'daily-recovered-marker') -Recurse

    $ambiguousIds = @()
    foreach ($value in @('first', 'second')) {
        [System.IO.File]::WriteAllText((Join-Path $invalidMarkerSource 'verified.json'), $value)
        $ambiguousOutput = @(& $binary --no-cache backup --json --time $future --tag gp-verified-marker $invalidMarkerSource)
        if ($LASTEXITCODE -ne 0) { throw 'Ambiguous fixture marker publication failed.' }
        $summary = @($ambiguousOutput | ForEach-Object { $_ | ConvertFrom-Json } |
            Where-Object { $_.message_type -eq 'summary' })
        if ($summary.Count -ne 1 -or $summary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
            throw 'Ambiguous fixture marker snapshot ID missing.'
        }
        $ambiguousIds += $summary[0].snapshot_id
    }
    $ambiguousRecovery = @(& node --import tsx scripts\rehearse-daily-backup.mts recover 2>&1)
    if ($LASTEXITCODE -eq 0 -or ($ambiguousRecovery -join "`n") -notmatch 'Fixture recovery marker order is ambiguous' -or
        (Test-Path -LiteralPath (Join-Path $root 'daily-recovered'))) {
        throw "Daily fixture recovery did not reject ambiguous marker order: $($ambiguousRecovery -join "`n")"
    }
    & $binary --no-cache forget @ambiguousIds
    if ($LASTEXITCODE -ne 0) { throw 'Failed to remove ambiguous fixture marker snapshots.' }
    Remove-Item -LiteralPath $invalidMarkerSource -Recurse
    $lockPath = Join-Path $root 'daily-run.lock'
    $lockFile = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::CreateNew)
    $lockFile.Close()
    try {
        $lockedRecovery = @(& node --import tsx scripts\rehearse-daily-backup.mts recover 2>&1)
        if ($LASTEXITCODE -eq 0 -or (Test-Path -LiteralPath (Join-Path $root 'daily-recovered'))) {
            throw "Daily fixture recovery ignored an active lock: $($lockedRecovery -join "`n")"
        }
        $lockedPrune = @(& node --import tsx scripts\rehearse-daily-backup.mts prune-retention 2>&1)
        if ($LASTEXITCODE -eq 0) {
            throw "Daily fixture prune ignored an active lock: $($lockedPrune -join "`n")"
        }
    } finally {
        Remove-Item -LiteralPath $lockPath
    }
    $secondBytes = [System.IO.File]::ReadAllBytes($markerPath)
    Remove-Item -LiteralPath $markerPath
    & node --import tsx scripts\rehearse-daily-backup.mts recover
    if ($LASTEXITCODE -ne 0) { throw 'Daily fixture off-site recovery failed.' }
    $remoteMarkerPath = Join-Path $root 'daily-recovered-marker\verified.json'
    $remoteMarker = [System.IO.File]::ReadAllBytes($remoteMarkerPath)
    if ([Convert]::ToHexString($remoteMarker) -ne [Convert]::ToHexString($secondBytes)) {
        throw 'Daily fixture off-site marker differs from the verified local marker.'
    }
    Copy-Item -LiteralPath $remoteMarkerPath -Destination $markerPath
    $target = Join-Path $root 'daily-recovered'
    $originalDumpHash = (Get-FileHash -LiteralPath (Join-Path $target 'database.dump') -Algorithm SHA256).Hash
    $repeatRecovery = @(& node --import tsx scripts\rehearse-daily-backup.mts recover 2>&1)
    if ($LASTEXITCODE -eq 0 -or
        (Get-FileHash -LiteralPath (Join-Path $target 'database.dump') -Algorithm SHA256).Hash -ne $originalDumpHash) {
        throw "Daily fixture recovery overwrote an existing destination: $($repeatRecovery -join "`n")"
    }
    $restoredManifest = Get-Content -LiteralPath (Join-Path $target 'manifest.json') -Raw | ConvertFrom-Json
    if ($second.capturedAt -ne $restoredManifest.capturedAt -or
        [datetimeoffset]$second.capturedAt -ge [datetimeoffset]$restoredManifest.completedAt) {
        throw 'Daily fixture marker does not use the snapshot transaction time.'
    }

    $env:TZ = 'UTC'
    $oldPublished = [DateTime]::UtcNow.AddDays(-31)
    $oldCaptured = $oldPublished.AddMinutes(-2).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
    $oldCompleted = $oldPublished.AddSeconds(-90).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
    $oldVerified = $oldPublished.AddMinutes(-1).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
    $oldDataTime = $oldPublished.AddMinutes(-2).ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
    $oldMarkerTime = $oldPublished.ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
    $oldDataDirectory = Join-Path $root 'old-retention-data'
    $oldMarkerDirectory = Join-Path $root 'old-retention-marker'
    $null = New-Item -ItemType Directory -Path $oldDataDirectory, $oldMarkerDirectory
    foreach ($name in @('globals.sql', 'database.dump', 'icons.json', 'manifest.json')) {
        Copy-Item -LiteralPath (Join-Path $target $name) -Destination (Join-Path $oldDataDirectory $name)
    }
    $oldManifestPath = Join-Path $oldDataDirectory 'manifest.json'
    $oldManifest = Get-Content -LiteralPath $oldManifestPath -Raw | ConvertFrom-Json
    $oldManifest.capturedAt = $oldCaptured
    $oldManifest.completedAt = $oldCompleted
    [System.IO.File]::WriteAllText($oldManifestPath, ($oldManifest | ConvertTo-Json -Depth 6 -Compress))
    $oldDataOutput = @(& $binary --no-cache backup --json --time $oldDataTime --tag gp-recovery-anchor $oldDataDirectory)
    if ($LASTEXITCODE -ne 0) { throw 'Old daily fixture data backup failed.' }
    $oldDataSummary = @($oldDataOutput | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
    if ($oldDataSummary.Count -ne 1 -or $oldDataSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
        throw 'Old daily fixture data snapshot ID missing.'
    }
    $oldMarker = @{
        format = 1
        snapshotId = $oldDataSummary[0].snapshot_id
        snapshotPath = '/' + $oldDataDirectory.Replace(':', '').Replace('\', '/')
        capturedAt = $oldCaptured
        verifiedAt = $oldVerified
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText((Join-Path $oldMarkerDirectory 'verified.json'), $oldMarker)
    $oldMarkerOutput = @(& $binary --no-cache backup --json --time $oldMarkerTime `
        --tag gp-verified-marker,gp-recovery-anchor $oldMarkerDirectory)
    if ($LASTEXITCODE -ne 0) { throw 'Old daily fixture marker backup failed.' }
    $oldMarkerSummary = @($oldMarkerOutput | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
    if ($oldMarkerSummary.Count -ne 1 -or $oldMarkerSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
        throw 'Old daily fixture marker snapshot ID missing.'
    }
    $env:GP_DAILY_FIXTURE_REJECT_RETENTION_DATA = '1'
    $deniedDataRemoval = @(& node --import tsx scripts\rehearse-daily-backup.mts prune-retention 2>&1)
    Remove-Item Env:\GP_DAILY_FIXTURE_REJECT_RETENTION_DATA
    if ($LASTEXITCODE -eq 0 -or ($deniedDataRemoval -join "`n") -notmatch 'Restic fixture retention data removal failed') {
        throw "Daily fixture did not report interrupted retention: $($deniedDataRemoval -join "`n")"
    }
    $afterDeniedRemoval = @((& $binary --no-cache snapshots --json) | ConvertFrom-Json | ForEach-Object { $_.id })
    if ($LASTEXITCODE -ne 0 -or $oldMarkerSummary[0].snapshot_id -in $afterDeniedRemoval -or
        $oldDataSummary[0].snapshot_id -notin $afterDeniedRemoval -or $second.snapshotId -notin $afterDeniedRemoval -or
        $unmarkedSummary[0].snapshot_id -notin $afterDeniedRemoval -or
        @($markers | Where-Object { $_.id -notin $afterDeniedRemoval }).Count -ne 0) {
        throw 'Interrupted fixture retention did not preserve the old data and current recovery pairs.'
    }
    $oldMarkerOutput = @(& $binary --no-cache backup --json --time $oldMarkerTime `
        --tag gp-verified-marker,gp-recovery-anchor $oldMarkerDirectory)
    if ($LASTEXITCODE -ne 0) { throw 'Old daily fixture marker republication failed.' }
    $oldMarkerSummary = @($oldMarkerOutput | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
    if ($oldMarkerSummary.Count -ne 1 -or $oldMarkerSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
        throw 'Republished old daily fixture marker snapshot ID missing.'
    }
    $pruneOutput = @(& node --import tsx scripts\rehearse-daily-backup.mts prune-retention)
    if ($LASTEXITCODE -ne 0) { throw 'Daily fixture pair-aware retention prune failed.' }
    $pruned = $pruneOutput | ConvertFrom-Json
    if (@($pruned.markerSnapshotIds).Count -ne 1 -or $pruned.markerSnapshotIds[0] -ne $oldMarkerSummary[0].snapshot_id -or
        @($pruned.dataSnapshotIds).Count -ne 1 -or $pruned.dataSnapshotIds[0] -ne $oldDataSummary[0].snapshot_id) {
        throw 'Daily fixture prune did not select the expired pair.'
    }
    $afterPrune = @((& $binary --no-cache snapshots --json) | ConvertFrom-Json | ForEach-Object { $_.id })
    if ($LASTEXITCODE -ne 0 -or $oldMarkerSummary[0].snapshot_id -in $afterPrune -or
        $oldDataSummary[0].snapshot_id -in $afterPrune -or $second.snapshotId -notin $afterPrune -or
        $unmarkedSummary[0].snapshot_id -notin $afterPrune -or
        @($markers | Where-Object { $_.id -notin $afterPrune }).Count -ne 0) {
        throw 'Daily fixture prune did not preserve the current recovery pairs.'
    }
    $postPruneRoot = Join-Path ([System.IO.Path]::GetTempPath()) "group-planner-recovery-$([guid]::NewGuid().ToString('N'))"
    $postPruneCreated = $false
    try {
        $null = New-Item -ItemType Directory -Path $postPruneRoot
        $postPruneCreated = $true
        $env:GP_DAILY_FIXTURE_ROOT = $postPruneRoot
        & node --import tsx scripts\rehearse-daily-backup.mts recover
        if ($LASTEXITCODE -ne 0 -or
            (Get-FileHash -LiteralPath (Join-Path $postPruneRoot 'daily-recovered\database.dump') -Algorithm SHA256).Hash -ne $originalDumpHash) {
            throw 'Daily fixture recovery after retention prune failed.'
        }
    } finally {
        $env:GP_DAILY_FIXTURE_ROOT = $root
        if ($postPruneCreated) { Remove-Item -LiteralPath $postPruneRoot -Recurse -Force }
    }
    Write-Output 'Repeated daily fixture backups, failures, off-site marker and exact-snapshot recovery passed.'
} finally {
    foreach ($variable in @(Get-ChildItem Env:)) {
        if ($variable.Name -match '^(RESTIC_|AWS_)' -or $variable.Name -in $variables) {
            Remove-Item -LiteralPath "Env:\$($variable.Name)"
        }
    }
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
    [Environment]::SetEnvironmentVariable('TZ', $previousTimeZone, 'Process')
}
