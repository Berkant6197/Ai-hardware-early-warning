param([Parameter(Mandatory=$true)][string]$UserId)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$stateDir = Join-Path $projectDir 'backend\data\autostart'
$resultFile = Join-Path $stateDir 'registration.json'
try {
    $taskName = 'Tez Hardware Telemetry'
    $launcher = Join-Path $PSScriptRoot 'start-background.ps1'
    $powershell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $action = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}"' -f $launcher) -WorkingDirectory $projectDir
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $UserId
    $trigger.Delay = 'PT20S'
    $principal = New-ScheduledTaskPrincipal -UserId $UserId -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Starts CPU sensors, local telemetry backend and collector after user sign-in.' -Force | Out-Null
    Start-ScheduledTask -TaskName $taskName
    @{success=$true; task=$taskName; registeredAt=(Get-Date -Format o)} | ConvertTo-Json | Set-Content -LiteralPath $resultFile
} catch {
    @{success=$false; error=$_.Exception.Message} | ConvertTo-Json | Set-Content -LiteralPath $resultFile
    exit 1
}
