$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location (Split-Path -Parent $PSScriptRoot)

$binary = $env:GP_RESTIC_REHEARSAL_BINARY
$endpoint = [uri]$env:S3_ENDPOINT
$source = $env:GP_ONLINE_BACKUP_DIRECTORY
$target = $env:GP_RESTIC_RESTORED_DIRECTORY
if (-not $binary -or -not (Test-Path -LiteralPath $binary -PathType Leaf) -or
    -not $source -or -not $target -or -not $env:S3_ACCESS_KEY -or -not $env:S3_SECRET_KEY -or
    -not $env:GP_RESTIC_READ_ONLY_ACCESS_KEY -or -not $env:GP_RESTIC_READ_ONLY_SECRET_KEY -or
    $endpoint.Scheme -ne 'http' -or $endpoint.Host -notin @('127.0.0.1', 'localhost') -or
    $endpoint.UserInfo -or $endpoint.AbsolutePath -ne '/' -or $endpoint.Query -or $endpoint.Fragment -or
    $env:S3_REGION -ne 'garage') {
    throw 'Restic rehearsal requires local disposable fixtures and a loopback Garage endpoint.'
}
$sourcePath = (Resolve-Path -LiteralPath $source).Path
$parent = Split-Path -Parent $sourcePath
if ((Split-Path -Leaf $sourcePath) -ne 'online' -or
    (Split-Path -Leaf $parent) -notmatch '^group-planner-recovery-[a-f0-9]{32}$' -or
    [System.IO.Path]::GetFullPath($target) -ne (Join-Path $parent 'restic-restored') -or
    (Test-Path -LiteralPath $target)) {
    throw 'Restic rehearsal source and fresh target must belong to the disposable recovery directory.'
}

$saved = @{}
$previousTimeZone = [Environment]::GetEnvironmentVariable('TZ', 'Process')
foreach ($variable in @(Get-ChildItem Env:)) {
    if ($variable.Name -match '^(RESTIC_|AWS_)') {
        $saved[$variable.Name] = $variable.Value
        Remove-Item -LiteralPath "Env:\$($variable.Name)"
    }
}
try {
    $env:RESTIC_PASSWORD = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $repositoryPrefix = "restic-$([guid]::NewGuid().ToString('N'))"
    $env:RESTIC_REPOSITORY = "s3:$($endpoint.AbsoluteUri.TrimEnd('/'))/backup-fixtures/$repositoryPrefix"
    $env:AWS_ACCESS_KEY_ID = $env:S3_ACCESS_KEY
    $env:AWS_SECRET_ACCESS_KEY = $env:S3_SECRET_KEY
    $env:AWS_DEFAULT_REGION = 'garage'

    & $binary --no-cache init
    if ($LASTEXITCODE -ne 0) { throw 'Restic fixture repository initialization failed.' }
    & $binary --no-cache backup $sourcePath
    if ($LASTEXITCODE -ne 0) { throw 'Restic fixture backup failed.' }
    & $binary --no-cache check --read-data
    if ($LASTEXITCODE -ne 0) { throw 'Restic fixture repository verification failed.' }

    $correctPassword = $env:RESTIC_PASSWORD
    $env:RESTIC_PASSWORD = 'synthetic-incorrect-password'
    & $binary --no-cache snapshots *> $null
    if ($LASTEXITCODE -eq 0) { throw 'Restic fixture accepted an incorrect password.' }
    $env:RESTIC_PASSWORD = $correctPassword

    $snapshotPath = '/' + $sourcePath.Replace(':', '').Replace('\', '/')
    & $binary --no-cache restore "latest:$snapshotPath" --target $target --verify
    if ($LASTEXITCODE -ne 0) { throw 'Restic fixture restore failed.' }
    foreach ($name in @('globals.sql', 'database.dump', 'icons.json', 'manifest.json')) {
        $before = (Get-FileHash -LiteralPath (Join-Path $sourcePath $name) -Algorithm SHA256).Hash
        $after = (Get-FileHash -LiteralPath (Join-Path $target $name) -Algorithm SHA256).Hash
        if ($before -ne $after) { throw "Restic restored fixture differs: $name" }
    }
    $readOnlyTarget = Join-Path $parent 'restic-read-only'
    $env:AWS_ACCESS_KEY_ID = $env:GP_RESTIC_READ_ONLY_ACCESS_KEY
    $env:AWS_SECRET_ACCESS_KEY = $env:GP_RESTIC_READ_ONLY_SECRET_KEY
    try {
        $locked = @(& $binary --no-cache restore "latest:$snapshotPath" --target (Join-Path $parent 'restic-read-only-locked') 2>&1)
        if ($LASTEXITCODE -eq 0) {
            throw 'Restic restore unexpectedly created a lock with a read-only credential.'
        }
        if (($locked -join "`n") -notmatch '(?s)unable to create lock in backend:.*(AccessDenied|Access Denied|Forbidden)') {
            throw "Restic read-only lock failed for an unexpected reason: $($locked -join "`n")"
        }
        & $binary --no-cache --no-lock restore "latest:$snapshotPath" --target $readOnlyTarget --verify
        if ($LASTEXITCODE -ne 0) { throw 'Read-only Restic fixture restore failed.' }
        foreach ($name in @('globals.sql', 'database.dump', 'icons.json', 'manifest.json')) {
            $before = (Get-FileHash -LiteralPath (Join-Path $sourcePath $name) -Algorithm SHA256).Hash
            $after = (Get-FileHash -LiteralPath (Join-Path $readOnlyTarget $name) -Algorithm SHA256).Hash
            if ($before -ne $after) { throw "Read-only Restic restored fixture differs: $name" }
        }
    } finally {
        $env:AWS_ACCESS_KEY_ID = $env:S3_ACCESS_KEY
        $env:AWS_SECRET_ACCESS_KEY = $env:S3_SECRET_KEY
    }

    $env:RESTIC_REPOSITORY = "s3:$($endpoint.AbsoluteUri.TrimEnd('/'))/backup-fixtures/$repositoryPrefix-history"
    $history = Join-Path $parent 'restic-history'
    $oldRestore = Join-Path $parent 'restic-history-old'
    $newRestore = Join-Path $parent 'restic-history-new'
    $null = New-Item -ItemType Directory -Path $history
    [System.IO.File]::WriteAllText((Join-Path $history 'changed.txt'), 'old')
    [System.IO.File]::WriteAllText((Join-Path $history 'deleted.txt'), 'deleted')
    [System.IO.File]::WriteAllText((Join-Path $history 'unchanged.txt'), 'unchanged')
    & $binary --no-cache init
    if ($LASTEXITCODE -ne 0) { throw 'Restic history fixture initialization failed.' }
    $first = @(& $binary --no-cache backup --json $history)
    if ($LASTEXITCODE -ne 0) { throw 'First Restic history backup failed.' }
    $firstSummary = @($first | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
    if ($firstSummary.Count -ne 1 -or $firstSummary[0].snapshot_id -notmatch '^[a-f0-9]{8,64}$') {
        throw 'First Restic history snapshot ID is missing.'
    }
    [System.IO.File]::WriteAllText((Join-Path $history 'changed.txt'), 'new')
    Remove-Item -LiteralPath (Join-Path $history 'deleted.txt')
    [System.IO.File]::WriteAllText((Join-Path $history 'added.txt'), 'added')
    $second = @(& $binary --no-cache backup --json $history)
    if ($LASTEXITCODE -ne 0) { throw 'Second Restic history backup failed.' }
    $secondSummary = @($second | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
    if ($secondSummary.Count -ne 1 -or $secondSummary[0].snapshot_id -notmatch '^[a-f0-9]{8,64}$' -or
        $secondSummary[0].snapshot_id -eq $firstSummary[0].snapshot_id -or $secondSummary[0].files_unmodified -lt 1) {
        throw 'Second Restic history snapshot is missing or did not retain an unchanged file.'
    }
    $historyPath = '/' + $history.Replace(':', '').Replace('\', '/')
    & $binary --no-cache restore "$($firstSummary[0].snapshot_id):$historyPath" --target $oldRestore --verify
    if ($LASTEXITCODE -ne 0) { throw 'First Restic history restore failed.' }
    & $binary --no-cache restore "$($secondSummary[0].snapshot_id):$historyPath" --target $newRestore --verify
    if ($LASTEXITCODE -ne 0) { throw 'Second Restic history restore failed.' }
    if ([System.IO.File]::ReadAllText((Join-Path $oldRestore 'changed.txt')) -ne 'old' -or
        [System.IO.File]::ReadAllText((Join-Path $oldRestore 'deleted.txt')) -ne 'deleted' -or
        (Test-Path -LiteralPath (Join-Path $oldRestore 'added.txt')) -or
        [System.IO.File]::ReadAllText((Join-Path $newRestore 'changed.txt')) -ne 'new' -or
        [System.IO.File]::ReadAllText((Join-Path $newRestore 'added.txt')) -ne 'added' -or
        (Test-Path -LiteralPath (Join-Path $newRestore 'deleted.txt')) -or
        [System.IO.File]::ReadAllText((Join-Path $oldRestore 'unchanged.txt')) -ne 'unchanged' -or
        [System.IO.File]::ReadAllText((Join-Path $newRestore 'unchanged.txt')) -ne 'unchanged') {
        throw 'Restic history restores do not match their snapshots.'
    }
    & node --import tsx scripts\rehearse-restic-corruption.mts
    if ($LASTEXITCODE -ne 0) { throw 'Restic corruption detection rehearsal failed.' }

    $env:RESTIC_REPOSITORY = "s3:$($endpoint.AbsoluteUri.TrimEnd('/'))/backup-fixtures/$repositoryPrefix-retention"
    $env:TZ = 'UTC'
    & $binary --no-cache init
    if ($LASTEXITCODE -ne 0) { throw 'Paired retention fixture initialization failed.' }
    $now = [DateTime]::UtcNow
    $pairs = @{}
    foreach ($age in @(31, 29, 30, 0)) {
        $dataDirectory = Join-Path $parent "retention-data-$age"
        $markerDirectory = Join-Path $parent "retention-marker-$age"
        $null = New-Item -ItemType Directory -Path $dataDirectory, $markerDirectory
        $dataFile = Join-Path $dataDirectory 'data.txt'
        [System.IO.File]::WriteAllText($dataFile, "synthetic retention data $age")
        $dataTime = $now.AddDays(-$age).AddMinutes(-1).ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
        $markerTime = if ($age -eq 30) { $now.AddDays(-30).AddMinutes(1) } else { $now.AddDays(-$age) }
        $markerTime = $markerTime.ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
        $dataOutput = @(& $binary --no-cache backup --json --time $dataTime --tag gp-retention-fixture $dataDirectory)
        if ($LASTEXITCODE -ne 0) { throw 'Paired retention data backup failed.' }
        $dataSummary = @($dataOutput | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
        if ($dataSummary.Count -ne 1 -or $dataSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
            throw 'Paired retention data snapshot ID missing.'
        }
        $dataPath = '/' + $dataDirectory.Replace(':', '').Replace('\', '/')
        $marker = @{
            snapshotId = $dataSummary[0].snapshot_id
            snapshotPath = $dataPath
            sha256 = (Get-FileHash -LiteralPath $dataFile -Algorithm SHA256).Hash
        } | ConvertTo-Json -Compress
        [System.IO.File]::WriteAllText((Join-Path $markerDirectory 'verified.json'), $marker)
        $markerOutput = @(& $binary --no-cache backup --json --time $markerTime --tag gp-retention-fixture $markerDirectory)
        if ($LASTEXITCODE -ne 0) { throw 'Paired retention marker backup failed.' }
        $markerSummary = @($markerOutput | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.message_type -eq 'summary' })
        if ($markerSummary.Count -ne 1 -or $markerSummary[0].snapshot_id -notmatch '^[a-f0-9]{64}$') {
            throw 'Paired retention marker snapshot ID missing.'
        }
        $pairs[$age] = @{
            dataId = $dataSummary[0].snapshot_id
            dataPath = $dataPath
            markerId = $markerSummary[0].snapshot_id
            markerPath = '/' + $markerDirectory.Replace(':', '').Replace('\', '/')
        }
    }
    & $binary --no-cache forget --tag gp-retention-fixture --keep-within 30d --group-by '' --prune
    if ($LASTEXITCODE -ne 0) { throw 'Paired retention fixture prune failed.' }
    $retainedJson = & $binary --no-cache snapshots --json --tag gp-retention-fixture
    if ($LASTEXITCODE -ne 0) { throw 'Paired retention fixture listing failed.' }
    $retained = @($retainedJson | ConvertFrom-Json | ForEach-Object { $_.id })
    if ($retained.Count -ne 5 -or $pairs[31].dataId -in $retained -or $pairs[31].markerId -in $retained -or
        $pairs[30].dataId -in $retained -or $pairs[30].markerId -notin $retained -or
        $pairs[29].dataId -notin $retained -or $pairs[29].markerId -notin $retained -or
        $pairs[0].dataId -notin $retained -or $pairs[0].markerId -notin $retained) {
        throw 'Paired retention fixture did not produce the expected boundary result.'
    }
    & $binary --no-cache check --read-data
    if ($LASTEXITCODE -ne 0) { throw 'Paired retention fixture post-prune check failed.' }
    $retainedMarker = Join-Path $parent 'retention-restored-marker'
    $retainedData = Join-Path $parent 'retention-restored-data'
    & $binary --no-cache restore "$($pairs[29].markerId):$($pairs[29].markerPath)" --target $retainedMarker --verify
    if ($LASTEXITCODE -ne 0) { throw 'Paired retention fixture marker restore failed.' }
    $recoveredMarker = Get-Content -LiteralPath (Join-Path $retainedMarker 'verified.json') -Raw | ConvertFrom-Json
    if ($recoveredMarker.snapshotId -ne $pairs[29].dataId -or $recoveredMarker.snapshotPath -ne $pairs[29].dataPath) {
        throw 'Paired retention marker references the wrong data snapshot.'
    }
    & $binary --no-cache restore "$($recoveredMarker.snapshotId):$($recoveredMarker.snapshotPath)" --target $retainedData --verify
    if ($LASTEXITCODE -ne 0 -or
        (Get-FileHash -LiteralPath (Join-Path $retainedData 'data.txt') -Algorithm SHA256).Hash -ne $recoveredMarker.sha256) {
        throw 'Paired retention fixture data restore did not match its marker.'
    }
    Write-Output 'A naive 30-day window orphaned the boundary marker; the 29-day pair remained recoverable.'
    Write-Output 'Restic synthetic S3 backup, recovery, snapshot history and corruption detection passed.'
} finally {
    foreach ($variable in @(Get-ChildItem Env:)) {
        if ($variable.Name -match '^(RESTIC_|AWS_)') { Remove-Item -LiteralPath "Env:\$($variable.Name)" }
    }
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
    [Environment]::SetEnvironmentVariable('TZ', $previousTimeZone, 'Process')
}
