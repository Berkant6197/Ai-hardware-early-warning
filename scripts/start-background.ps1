param([switch]$Once)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$stateDir = Join-Path $projectDir 'backend\data\autostart'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
$config = Get-Content (Join-Path $stateDir 'config.json') -Raw | ConvertFrom-Json
$lhmExe = Join-Path $projectDir 'backend\data\tools\LibreHardwareMonitor\LibreHardwareMonitor.exe'
$backendDir = Join-Path $projectDir 'backend'
$collectorFile = Join-Path $projectDir 'collector\main.py'
$backendFile = Join-Path $backendDir 'dist\main.js'
$api = 'http://127.0.0.1:3001/api'
$mutex = New-Object System.Threading.Mutex($false, 'Local\TezHardwareTelemetryStartup')
if (-not $mutex.WaitOne(0)) { $mutex.Dispose(); exit 0 }

function Write-StartupLog([string]$Message) {
    Add-Content -LiteralPath (Join-Path $stateDir 'startup.log') -Value ("{0} {1}" -f (Get-Date -Format o), $Message)
}

function Start-BackgroundProcess([string]$Executable, [string]$Arguments, [string]$Directory, [string]$Name) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $options = @{
        FilePath = $Executable
        WorkingDirectory = $Directory
        WindowStyle = 'Hidden'
        PassThru = $true
        RedirectStandardOutput = Join-Path $stateDir "$Name-$stamp.log"
        RedirectStandardError = Join-Path $stateDir "$Name-$stamp-error.log"
    }
    if ($Arguments) { $options.ArgumentList = $Arguments }
    $process = Start-Process @options
    Write-StartupLog "$Name started with PID $($process.Id)"
    return $process
}

try {
    Write-StartupLog 'Background startup supervisor started'
    $bootTime = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')
    $env:PORT = '3001'
    $env:DB_TYPE = 'sqlite'
    $env:SQLITE_PATH = 'data/live-test/telemetry.sqlite'
    $env:LLM_PROVIDER = 'rag-local'
    $backendProcess = $null
    do {
        try {
            $processes = @(Get-CimInstance Win32_Process)
            $lhm = @($processes | Where-Object { $_.ExecutablePath -eq $lhmExe })
            if (-not $lhm.Count) {
                $null = Start-BackgroundProcess $lhmExe '' (Split-Path $lhmExe) 'sensors'
            }

            $ready = $false
            try {
                $health = Invoke-RestMethod "$api/health" -TimeoutSec 3
                $ready = $health.status -eq 'ok' -and $health.dbType -eq 'sqlite'
            } catch { }
            if (-not $ready -and (-not $backendProcess -or $backendProcess.HasExited)) {
                $backendProcess = Start-BackgroundProcess $config.node ('"{0}"' -f $backendFile) $backendDir 'backend'
            }
            if ($ready) {
                $collectors = @($processes | Where-Object {
                    $_.ExecutablePath -eq $config.python -and
                    ($_.CommandLine.Contains($collectorFile) -or $_.CommandLine.Contains('collector/main.py')) -and
                    $_.CommandLine.Contains("$api/telemetry")
                })
                if (-not $collectors.Count) {
                    $arguments = '-u "{0}" --interval 2 --api-url {1}/telemetry' -f $collectorFile, $api
                    $null = Start-BackgroundProcess $config.python $arguments $projectDir 'collector'
                }
            }
            $latest = $null
            if ($ready) {
                try { $latest = Invoke-RestMethod "$api/telemetry/latest" -TimeoutSec 3 } catch { }
            }
            @{
                checkedAt = (Get-Date).ToUniversalTime().ToString('o')
                bootTime = $bootTime
                sensorProcessCount = $lhm.Count
                backendReady = $ready
                latestTimestamp = $latest.timestampIso
                cpuTempC = $latest.cpuTempC
                dataStatus = $latest.dataStatus
            } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $stateDir 'status.json')
        } catch {
            Write-StartupLog ("Startup check failed: " + $_.Exception.Message)
        }
        if (-not $Once) { Start-Sleep -Seconds 15 }
    } while (-not $Once)
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
