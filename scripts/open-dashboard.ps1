$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:3001/'
$project = Split-Path -Parent $PSScriptRoot

function Test-DashboardReady {
    try {
        $health = Invoke-RestMethod ($url + 'api/health') -TimeoutSec 2
        return $health.status -eq 'ok' -and $null -ne $health.snapshotCount
    } catch {
        return $false
    }
}

try {
    if (-not (Test-DashboardReady)) {
        $launcher = Join-Path $PSScriptRoot 'start-background.ps1'
        if (-not (Test-Path (Join-Path $project 'backend\data\autostart\config.json'))) {
            throw 'Yerel telemetri ayarlari bulunamadi. README dosyasindaki Windows kurulumuna bakin.'
        }
        Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -WorkingDirectory $project -ArgumentList (
            '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}"' -f $launcher
        )
        $deadline = (Get-Date).AddSeconds(35)
        while (-not (Test-DashboardReady)) {
            if ((Get-Date) -ge $deadline) { throw 'Yerel telemetri servisi baslamadi.' }
            Start-Sleep -Milliseconds 500
        }
    }

    $panel = Join-Path $env:LOCALAPPDATA 'Programs/DonanimIzleyici/panel/DonanimPanel.exe'
    if (-not (Test-Path -LiteralPath $panel)) {
        $panel = Get-ChildItem -Path (Join-Path $project 'build/windows/stage-*/app/panel/DonanimPanel.exe') -File |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
    }
    if (-not $panel) { throw 'Masaustu panelini kurun veya installer/windows/build.ps1 ile derleyin.' }
    Start-Process -FilePath $panel -ArgumentList '--monitor-port=3001'
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Donanim Izleyici')
}
