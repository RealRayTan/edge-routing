<#
.SYNOPSIS
    Safely fetch /<TOKEN>/clash subscription, merge local TUN/UI overlay,
    validate with `concord -t`, atomically swap profile.yaml, and hot-reload Concord.
.PARAMETER HomeDir
    Concord runtime directory (default: D:\Concord). Never inside a Git repo.
.PARAMETER SubUrl
    Optional subscription URL. If omitted, reads from <HomeDir>\sub-url.txt.
.PARAMETER SourceFile
    Optional local YAML file to use instead of downloading from SubUrl.
.PARAMETER SkipReload
    Validate and write profile.yaml without calling the local Clash API to reload.
.PARAMETER PauseOnError
    Keep the console window open on failure (and pause briefly on success) when invoked from the tray.
#>
[CmdletBinding()]
param(
    [string]$HomeDir = 'D:\Concord',
    [string]$SubUrl = '',
    [string]$SourceFile = '',
    [switch]$SkipReload,
    [switch]$PauseOnError
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

try {
$concordExe = Join-Path $HomeDir 'concord.exe'
if (-not (Test-Path $concordExe)) {
    throw "concord.exe not found at $concordExe"
}

$overlayPath = Join-Path $HomeDir 'local-overlay.yaml'
if (-not (Test-Path $overlayPath)) {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $secret = ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
    $defaultOverlay = @"
external-controller: 127.0.0.1:9090
secret: "$secret"
external-ui: ui

profile:
  store-selected: true
  store-fake-ip: true

tun:
  enable: true
  device: ConcordTUN
  stack: mixed
  auto-route: true
  auto-detect-interface: true
  strict-route: true
  dns-hijack:
    - "any:53"
    - "tcp://any:53"
"@
    [System.IO.File]::WriteAllText($overlayPath, $defaultOverlay, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "[init] Created $overlayPath with generated local controller secret." -ForegroundColor Cyan
}

$rawCandidate = Join-Path $HomeDir 'profile.raw.candidate.yaml'
$mergedCandidate = Join-Path $HomeDir 'profile.candidate.yaml'
$rawActive = Join-Path $HomeDir 'profile.raw.yaml'
$profileActive = Join-Path $HomeDir 'profile.yaml'

if ($SourceFile) {
    if (-not (Test-Path $SourceFile)) {
        throw "SourceFile not found: $SourceFile"
    }
    Copy-Item -Path $SourceFile -Destination $rawCandidate -Force
    Write-Host "[source] Using local YAML: $SourceFile" -ForegroundColor Cyan
} else {
    if (-not $SubUrl) {
        $subUrlFile = Join-Path $HomeDir 'sub-url.txt'
        if (-not (Test-Path $subUrlFile)) {
            throw "Missing $subUrlFile. Put your /<TOKEN>/clash URL in $subUrlFile (single line) or pass -SourceFile."
        }
        $SubUrl = (Get-Content -Path $subUrlFile -Raw -Encoding UTF8).TrimStart([char]0xFEFF).Trim()
    }
    if (-not $SubUrl) {
        throw "Subscription URL is empty."
    }
    Write-Host "[fetch] Downloading subscription..." -ForegroundColor Cyan
    $curlArgs = @('-fsSLg', '--ssl-revoke-best-effort', '--connect-timeout', '15', '--max-time', '45', '-o', $rawCandidate, $SubUrl)
    & curl.exe @curlArgs
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $rawCandidate)) {
        throw "Failed to fetch subscription (curl exit code: $LASTEXITCODE)"
    }
}

$rawText = [System.IO.File]::ReadAllText($rawCandidate, [System.Text.Encoding]::UTF8).TrimEnd()
$overlayText = [System.IO.File]::ReadAllText($overlayPath, [System.Text.Encoding]::UTF8).Trim()

# Strip any existing top-level keys that local-overlay manages so there are no duplicate keys
$managedKeys = @('external-controller', 'secret', 'external-ui')
$filteredLines = foreach ($line in ($rawText -split "`r?`n")) {
    $skip = $false
    foreach ($k in $managedKeys) {
        if ($line -match "^${k}\s*:") {
            $skip = $true
            break
        }
    }
    if (-not $skip) { $line }
}

$merged = ($filteredLines -join "`n").TrimEnd() + "`n`n# --- Local Windows Concord Overlay ---`n" + $overlayText + "`n"
[System.IO.File]::WriteAllText($mergedCandidate, $merged, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "[check] Validating candidate profile with concord -t..." -ForegroundColor Cyan
$checkOutput = & $concordExe -t -c $mergedCandidate 2>&1
$checkExit = $LASTEXITCODE
$checkStr = ($checkOutput | Out-String).Trim()
if ($checkExit -ne 0) {
    Remove-Item -Path $rawCandidate, $mergedCandidate -Force -EA SilentlyContinue
    throw "concord -t validation failed (exit $checkExit): $checkStr"
}
Write-Host "[check] Passed: $checkStr" -ForegroundColor Green

Move-Item -Path $rawCandidate -Destination $rawActive -Force
Move-Item -Path $mergedCandidate -Destination $profileActive -Force
Write-Host "[saved] Atomically updated $profileActive" -ForegroundColor Green

if ($SkipReload) {
    exit 0
}

# Try hot-reload via local Clash REST API
$controller = '127.0.0.1:9090'
$apiSecret = ''
if ($overlayText -match '(?m)^external-controller:\s*["'']?([^"''\r\n]+)["'']?') {
    $controller = $Matches[1].Trim()
}
if ($overlayText -match '(?m)^secret:\s*["'']?([^"''\r\n]+)["'']?') {
    $apiSecret = $Matches[1].Trim()
}

try {
    $headers = @{ 'Content-Type' = 'application/json' }
    if ($apiSecret) {
        $headers['Authorization'] = "Bearer $apiSecret"
    }
    $body = (@{ path = $profileActive } | ConvertTo-Json -Compress)
    Invoke-RestMethod -Method Put -Uri "http://$controller/configs?force=true" -Headers $headers -Body $body -TimeoutSec 5 | Out-Null
    Write-Host "[reload] Hot-reloaded running Concord via http://$controller" -ForegroundColor Green
} catch {
    Write-Host "[info] Concord API not reachable at http://$controller (service may be stopped; new profile will apply on next start)." -ForegroundColor Yellow
}

if ($PauseOnError) {
    Start-Sleep -Seconds 2
}
} catch {
    Write-Host "[error] $($_.Exception.Message)" -ForegroundColor Red
    if ($PauseOnError) {
        Read-Host "Press Enter to close" | Out-Null
    }
    exit 1
}
