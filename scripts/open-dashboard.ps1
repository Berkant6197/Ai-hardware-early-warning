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

    $edge = @(${env:ProgramFiles(x86)}, $env:ProgramFiles) | Where-Object { $_ } |
        ForEach-Object { Join-Path $_ 'Microsoft\Edge\Application\msedge.exe' } |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($edge) {
        Start-Process -FilePath $edge -ArgumentList "--app=$url"
    } else {
        Start-Process $url
    }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Donanim Izleyici')
}
