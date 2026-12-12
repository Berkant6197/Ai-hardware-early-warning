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
$dashboard = 'http://127.0.0.1:3001/'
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
    $null = $process.Handle
    Write-StartupLog "$Name started with PID $($process.Id)"
    return $process
}

function Start-Collector {
    $arguments = '-X faulthandler -u "{0}" --interval 2 --api-url {1}/telemetry' -f $collectorFile, $api
    Start-BackgroundProcess $config.python $arguments $projectDir 'collector'
}

function Write-CollectorExit($Process) {
    $exitCode = $Process.ExitCode
    if ($null -eq $exitCode) {
        Write-StartupLog "Collector PID $($Process.Id) exited (exit code unavailable)"
    } else {
        Write-StartupLog ("Collector PID {0} exited with code {1} (0x{1:X8})" -f $Process.Id, $exitCode)
    }
}

try {
    Write-StartupLog 'Background startup supervisor started'
    $bootTime = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')
    $env:PORT = '3001'
    $env:DB_TYPE = 'sqlite'
    $env:SQLITE_PATH = 'data/live-test/telemetry.sqlite'
    $env:LLM_PROVIDER = 'rag-local'
    $backendProcess = $null
    $collectorProcess = $null
    $trayIcon = $null
    $lastAlertId = 0
    $startedAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if (-not $Once) {
        try {
            Add-Type -AssemblyName System.Windows.Forms
            Add-Type -AssemblyName System.Drawing
            $trayIcon = New-Object Windows.Forms.NotifyIcon
            $trayIcon.Icon = [Drawing.SystemIcons]::Information
            $trayIcon.Text = 'Donanim Izleyici'
            $menu = New-Object Windows.Forms.ContextMenuStrip
            $openItem = $menu.Items.Add('Donanim izleyiciyi ac')
            $openItem.add_Click({ Start-Process $dashboard })
            $trayIcon.ContextMenuStrip = $menu
            $trayIcon.add_DoubleClick({ Start-Process $dashboard })
            $trayIcon.add_BalloonTipClicked({ Start-Process $dashboard })
            $trayIcon.add_BalloonTipShown({
                Write-StartupLog "Windows reported the notification shown for alert $script:notificationAlertId"
            })
            $trayIcon.Visible = $true
        } catch {
            Write-StartupLog ("Tray unavailable: " + $_.Exception.Message)
        }
    }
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
                    $_.Name -eq 'python.exe' -and $_.CommandLine -and
                    ($_.CommandLine.Contains($collectorFile) -or $_.CommandLine.Contains('collector/main.py')) -and
                    $_.CommandLine.Contains("$api/telemetry")
                })
                if ($collectorProcess -and $collectorProcess.HasExited) {
                    Write-CollectorExit $collectorProcess
                    $collectorProcess = $null
                }
                if (-not $collectorProcess) {
                    if ($collectors.Count) {
                        $preferred = $collectors | Sort-Object -Property @{Expression={ $_.ExecutablePath -eq $config.python };Descending=$true} |
                            Select-Object -First 1
                        $collectorProcess = Get-Process -Id $preferred.ProcessId -ErrorAction SilentlyContinue
                        if ($collectorProcess) { $null = $collectorProcess.Handle }
                    } else {
                        $collectorProcess = Start-Collector
                    }
                }
            }
            $latest = $null
            if ($ready) {
                try { $latest = Invoke-RestMethod "$api/telemetry/latest" -TimeoutSec 3 } catch { }
                if ($trayIcon -and $latest.host) {
                    try {
                        $hostName = [Uri]::EscapeDataString($latest.host)
                        $alerts = Invoke-RestMethod "$api/analysis/alerts?host=$hostName&limit=50" -TimeoutSec 3
                        $newAlerts = @($alerts | Where-Object { $_.id -gt $lastAlertId -and $_.detectedAtMs -ge $startedAtMs -and
                                $_.severity -in @('WARNING', 'CRITICAL') } | Sort-Object id)
                        if ($newAlerts.Count) {
                            $alert = $newAlerts[-1]
                            $icon = if ($alert.severity -eq 'CRITICAL') { 'Error' } else { 'Warning' }
                            $body = if ($newAlerts.Count -gt 1) { "$($newAlerts.Count) yeni uyari. Ayrintilar icin tikla." } else { $alert.description }
                            $script:notificationAlertId = $alert.id
                            $trayIcon.ShowBalloonTip(6000, $alert.title, $body, $icon)
                            Write-StartupLog "Notification submitted to Windows for alert $($alert.id)"
                            $lastAlertId = $alert.id
                        }
                    } catch {
                        Write-StartupLog ("Alert check failed: " + $_.Exception.Message)
                    }
                }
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
        if (-not $Once) {
            $nextCheck = (Get-Date).AddSeconds(15)
            $recoveredCollector = $false
            while ((Get-Date) -lt $nextCheck) {
                if ($ready -and $collectorProcess -and $collectorProcess.HasExited -and -not $recoveredCollector) {
                    $recoveredCollector = $true
                    try {
                        Write-CollectorExit $collectorProcess
                        $collectorProcess = Start-Collector
                    } catch {
                        Write-StartupLog ("Collector recovery failed: " + $_.Exception.Message)
                    }
                }
                if ($trayIcon) { [Windows.Forms.Application]::DoEvents() }
                Start-Sleep -Milliseconds 250
            }
        }
    } while (-not $Once)
} finally {
    if ($trayIcon) { $trayIcon.Dispose() }
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
