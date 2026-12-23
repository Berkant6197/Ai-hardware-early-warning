param(
    [string]$Compiler,
    [string]$Python
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$build = Join-Path $repo 'build/windows'
$downloads = New-Item -Force -ItemType Directory (Join-Path $build 'downloads')
$release = New-Item -Force -ItemType Directory (Join-Path $build 'release')
$work = New-Item -ItemType Directory (Join-Path $build ('stage-' + [guid]::NewGuid().ToString('N').Substring(0,8)))
$payload = New-Item -ItemType Directory (Join-Path $work.FullName 'app')
$backend = New-Item -ItemType Directory (Join-Path $payload.FullName 'backend')
$runtime = New-Item -ItemType Directory (Join-Path $payload.FullName 'runtime')
$sensors = New-Item -ItemType Directory (Join-Path $payload.FullName 'sensors')
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source

function Get-VerifiedArchive($Name, $Url, $Sha256) {
    $zip = Join-Path $downloads.FullName $Name
    if (-not (Test-Path -LiteralPath $zip)) {
        Invoke-WebRequest -Uri $Url -OutFile "$zip.download" -TimeoutSec 120
        if ((Get-FileHash -LiteralPath "$zip.download").Hash -ne $Sha256) {
            throw "SHA-256 mismatch: $Name"
        }
        Move-Item -LiteralPath "$zip.download" -Destination $zip
    }
    if ((Get-FileHash -LiteralPath $zip).Hash -ne $Sha256) {
        throw "SHA-256 mismatch: $Name"
    }
    return $zip
}

if (-not $Compiler) {
    $Compiler = Join-Path $build 'inno/ISCC.exe'
    if (-not (Test-Path -LiteralPath $Compiler)) {
        $Compiler = (Get-Command ISCC.exe -ErrorAction Stop).Source
    }
}
if (-not $Python) {
    $Python = Join-Path $build 'python/Scripts/python.exe'
    if (-not (Test-Path -LiteralPath $Python)) {
        throw 'Create build/windows/python and install the build dependencies described in README.md.'
    }
}

$nodeZip = Get-VerifiedArchive 'node-v24.24.0-win-x64.zip' `
    'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip' `
    '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$sensorZip = Get-VerifiedArchive 'LibreHardwareMonitor-v0.9.6.zip' `
    'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/v0.9.6/LibreHardwareMonitor.zip' `
    '086d9f1b5a99e643edc2cfaaac16051685b551e4c5ac0b32a57c58c0e529c001'
Expand-Archive -LiteralPath $nodeZip -DestinationPath $work.FullName
foreach ($name in @('node.exe','LICENSE')) {
    Copy-Item -LiteralPath (Join-Path $work.FullName "node-v24.24.0-win-x64/$name") -Destination $runtime.FullName
}
Expand-Archive -LiteralPath $sensorZip -DestinationPath $sensors.FullName
$panelZip = Get-VerifiedArchive 'electron-v45.8.2-win32-x64.zip' `
    'https://github.com/electron/electron/releases/download/v45.8.2/electron-v45.8.2-win32-x64.zip' `
    '995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3'
$panelDir = Join-Path $payload.FullName 'panel'
Expand-Archive -LiteralPath $panelZip -DestinationPath $panelDir
Rename-Item -LiteralPath (Join-Path $panelDir 'electron.exe') -NewName 'DonanimPanel.exe'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'panel') -Destination (Join-Path $panelDir 'resources/app') -Recurse
$sensorLicense = Join-Path $downloads.FullName 'LibreHardwareMonitor-LICENSE'
if (-not (Test-Path -LiteralPath $sensorLicense)) {
    Invoke-WebRequest 'https://raw.githubusercontent.com/LibreHardwareMonitor/LibreHardwareMonitor/v0.9.6/LICENSE' -OutFile $sensorLicense
}
Copy-Item -LiteralPath $sensorLicense -Destination (Join-Path $sensors.FullName 'LICENSE.LibreHardwareMonitor')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LibreHardwareMonitor.config') -Destination $sensors.FullName
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Kullanim.txt') -Destination $payload.FullName

Push-Location (Join-Path $repo 'backend')
try {
    & $npm run build
    if ($LASTEXITCODE) { throw "Backend build failed (exit $LASTEXITCODE)." }
} finally { Pop-Location }
foreach ($name in @('dist','public','package.json','package-lock.json')) {
    Copy-Item -LiteralPath (Join-Path $repo "backend/$name") -Destination $backend.FullName -Recurse
}
Push-Location $backend.FullName
try {
    & $npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline
    if ($LASTEXITCODE) { throw "Production dependencies failed (exit $LASTEXITCODE)." }
} finally { Pop-Location }

Push-Location $work.FullName
try {
    & $Python -m PyInstaller --noconfirm --onedir --console --name collector `
        --log-level WARN `
        --hidden-import wmi --hidden-import pythoncom --hidden-import win32com.client `
        (Join-Path $repo 'collector/main.py')
    if ($LASTEXITCODE) { throw "Collector packaging failed (exit $LASTEXITCODE)." }
    & $Python -m PyInstaller --noconfirm --onedir --windowed --uac-admin --name DonanimIzleyici `
        --log-level WARN `
        (Join-Path $PSScriptRoot 'launcher.py')
    if ($LASTEXITCODE) { throw "Launcher packaging failed (exit $LASTEXITCODE)." }
} finally { Pop-Location }
Copy-Item -LiteralPath (Join-Path $work.FullName 'dist/collector') -Destination $payload.FullName -Recurse
Get-ChildItem -LiteralPath (Join-Path $work.FullName 'dist/DonanimIzleyici') -Force | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $payload.FullName -Recurse
}
& $Python (Join-Path $PSScriptRoot 'python-notices.py') (Join-Path $payload.FullName 'licenses/python')
if ($LASTEXITCODE) { throw "Python license collection failed (exit $LASTEXITCODE)." }

foreach ($name in @('DonanimIzleyici.exe','collector/collector.exe','runtime/node.exe',
    'backend/dist/main.js','backend/public/index.html','sensors/LibreHardwareMonitor.exe')) {
    if (-not (Test-Path -LiteralPath (Join-Path $payload.FullName $name) -PathType Leaf)) {
        throw "Missing package file: $name"
    }
}
& $Compiler /Q "/DPayload=$($payload.FullName)" "/DReleaseDir=$($release.FullName)" (Join-Path $PSScriptRoot 'DonanimIzleyici.iss')
if ($LASTEXITCODE) { throw "Windows installer compile failed (exit $LASTEXITCODE)." }

$setup = Join-Path $release.FullName 'DonanimIzleyici-Kurulum.exe'
(Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant() + '  DonanimIzleyici-Kurulum.exe' |
    Set-Content -LiteralPath "$setup.sha256" -Encoding ascii
Compress-Archive -LiteralPath @($setup, "$setup.sha256") -DestinationPath (Join-Path $release.FullName 'DonanimIzleyici-Kurulum.zip') -CompressionLevel NoCompression -Force
Write-Output $setup
