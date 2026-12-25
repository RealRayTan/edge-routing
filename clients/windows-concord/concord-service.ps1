<#
.SYNOPSIS
    Zero-GUI Windows background supervisor for Concord (NT AUTHORITY\SYSTEM Scheduled Task).
    Runs concord.exe directly as a single process with zero extra wrapper/GUI overhead.
.PARAMETER Action
    install | uninstall | start | stop | restart | status | ui
.PARAMETER HomeDir
    Concord runtime directory (default: D:\Concord).
.PARAMETER TaskName
    Windows Scheduled Task name (default: ConcordProxy).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('install', 'uninstall', 'start', 'stop', 'restart', 'status', 'ui')]
    [string]$Action,
    [string]$HomeDir = 'D:\Concord',
    [string]$TaskName = 'ConcordProxy'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Test-IsAdmin {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-SelfElevated {
    param([string]$Act)
    $argList = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Action $Act -HomeDir `"$HomeDir`" -TaskName `"$TaskName`""
    $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $argList -PassThru -Wait
    exit $p.ExitCode
}

function Get-ControllerInfo {
    $overlayPath = Join-Path $HomeDir 'local-overlay.yaml'
    $ctrl = '127.0.0.1:9090'
    $secret = ''
    if (Test-Path $overlayPath) {
        $text = Get-Content -Path $overlayPath -Raw -Encoding UTF8
        if ($text -match '(?m)^external-controller:\s*["'']?([^"''\r\n]+)["'']?') {
            $ctrl = $Matches[1].Trim()
        }
        if ($text -match '(?m)^secret:\s*["'']?([^"''\r\n]+)["'']?') {
            $secret = $Matches[1].Trim()
        }
    }
    $parts = $ctrl -split ':', 2
    $hostName = $parts[0]
    $portNum = if ($parts.Count -gt 1) { $parts[1] } else { '9090' }
    return @{
        Controller = $ctrl
        Host       = $hostName
        Port       = $portNum
        Secret     = $secret
    }
}

if ($Action -eq 'ui') {
    $info = Get-ControllerInfo
    $url = "http://$($info.Controller)/ui/?http=true&hostname=$($info.Host)&port=$($info.Port)&label=Concord"
    if ($info.Secret) {
        $url += "&secret=$([Uri]::EscapeDataString($info.Secret))"
    }
    Write-Host "[ui] Opening Zashboard at http://$($info.Controller)/ui/ (auto-login)" -ForegroundColor Cyan
    Start-Process $url
    exit 0
}

if ($Action -eq 'status') {
    $task = Get-ScheduledTask -TaskName $TaskName -EA SilentlyContinue
    if ($task) {
        Write-Host ("Task   : {0} (State={1})" -f $task.TaskName, $task.State) -ForegroundColor Cyan
    } else {
        Write-Host ("Task   : {0} (Not Installed)" -f $TaskName) -ForegroundColor Yellow
    }
    $procs = Get-Process -Name 'concord' -EA SilentlyContinue
    if ($procs) {
        foreach ($p in $procs) {
            $memMb = [math]::Round($p.WorkingSet64 / 1MB, 1)
            $cpu = if ($null -ne $p.CPU) { [math]::Round($p.CPU, 2) } else { 0 }
            Write-Host ("Process: concord.exe PID={0} RAM={1} MB CPU={2}s" -f $p.Id, $memMb, $cpu) -ForegroundColor Green
        }
    } else {
        Write-Host "Process: concord.exe is NOT running" -ForegroundColor Yellow
    }
    $info = Get-ControllerInfo
    Write-Host ("Panel  : http://{0}/ui/" -f $info.Controller) -ForegroundColor Cyan
    exit 0
}

if (-not (Test-IsAdmin)) {
    Write-Host "[uac] Action '$Action' requires Administrator privileges..." -ForegroundColor Yellow
    Invoke-SelfElevated -Act $Action
}

$concordExe = Join-Path $HomeDir 'concord.exe'
$profilePath = Join-Path $HomeDir 'profile.yaml'

switch ($Action) {
    'install' {
        if (-not (Test-Path $concordExe)) { throw "concord.exe not found at $concordExe" }
        if (-not (Test-Path $profilePath)) { throw "profile.yaml not found at $profilePath. Run update-sub.ps1 first." }

        $checkOut = & $concordExe -t -c $profilePath 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "concord -t failed before install: $($checkOut | Out-String)"
        }

        $taskAction = New-ScheduledTaskAction -Execute $concordExe -Argument "run -d `"$HomeDir`" -c `"$profilePath`"" -WorkingDirectory $HomeDir
        $taskTrigger = New-ScheduledTaskTrigger -AtStartup
        $taskPrincipal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        $taskSettings = New-ScheduledTaskSettingsSet `
            -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries `
            -DontStopOnIdleEnd `
            -ExecutionTimeLimit ([TimeSpan]::Zero) `
            -RestartCount 3 `
            -RestartInterval (New-TimeSpan -Minutes 1) `
            -MultipleInstances IgnoreNew

        Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $taskTrigger -Principal $taskPrincipal -Settings $taskSettings -Description 'Headless Rust Concord proxy core (edge-routing)' -Force | Out-Null
        Write-Host "[install] Registered SYSTEM startup task '$TaskName' (zero-GUI, auto-start at boot)." -ForegroundColor Green
    }
    'uninstall' {
        Stop-ScheduledTask -TaskName $TaskName -EA SilentlyContinue
        Get-Process -Name 'concord' -EA SilentlyContinue | Stop-Process -Force -EA SilentlyContinue
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -EA SilentlyContinue
        Write-Host "[uninstall] Removed task '$TaskName' and stopped concord.exe." -ForegroundColor Green
    }
    'start' {
        Start-ScheduledTask -TaskName $TaskName
        Start-Sleep -Milliseconds 1200
        $p = Get-Process -Name 'concord' -EA SilentlyContinue | Select-Object -First 1
        if ($p) {
            Write-Host ("[start] concord.exe running (PID={0}, RAM={1} MB)" -f $p.Id, [math]::Round($p.WorkingSet64 / 1MB, 1)) -ForegroundColor Green
        } else {
            Write-Host "[start] Task started; check status in a moment." -ForegroundColor Yellow
        }
    }
    'stop' {
        Stop-ScheduledTask -TaskName $TaskName -EA SilentlyContinue
        Get-Process -Name 'concord' -EA SilentlyContinue | Stop-Process -Force -EA SilentlyContinue
        Write-Host "[stop] Stopped Concord." -ForegroundColor Green
    }
    'restart' {
        Stop-ScheduledTask -TaskName $TaskName -EA SilentlyContinue
        Get-Process -Name 'concord' -EA SilentlyContinue | Stop-Process -Force -EA SilentlyContinue
        Start-Sleep -Milliseconds 500
        Start-ScheduledTask -TaskName $TaskName
        Start-Sleep -Milliseconds 1200
        $p = Get-Process -Name 'concord' -EA SilentlyContinue | Select-Object -First 1
        if ($p) {
            Write-Host ("[restart] concord.exe running (PID={0}, RAM={1} MB)" -f $p.Id, [math]::Round($p.WorkingSet64 / 1MB, 1)) -ForegroundColor Green
        } else {
            Write-Host "[restart] Task restarted; verify with status." -ForegroundColor Yellow
        }
    }
}
