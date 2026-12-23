#ifndef Payload
  #error Pass the staged application directory with /DPayload=...
#endif
#ifndef ReleaseDir
  #error Pass the installer output directory with /DReleaseDir=...
#endif

[Setup]
AppId={{EB03BF1E-EEBE-4ED5-BD58-1C07A554E055}
AppName=Donanım İzleyici
AppVersion=1.0.5
VersionInfoVersion=1.0.5.0
AppPublisher=Donanım İzleyici
DefaultDirName={localappdata}\Programs\DonanimIzleyici
DefaultGroupName=Donanım İzleyici
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.17763
OutputDir={#ReleaseDir}
OutputBaseFilename=DonanimIzleyici-Kurulum
Compression=lzma2
SolidCompression=yes
CloseApplications=no
UninstallDisplayIcon={app}\DonanimIzleyici.exe

[Languages]
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "autostart"; Description: "Windows oturumu açıldığında ölçümleri başlat"; Flags: unchecked

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userdesktop}\Donanım İzleyici"; Filename: "{app}\DonanimIzleyici.exe"; WorkingDir: "{app}"
Name: "{group}\Donanım İzleyici"; Filename: "{app}\DonanimIzleyici.exe"; WorkingDir: "{app}"
Name: "{group}\Donanım İzleyici'yi durdur"; Filename: "{app}\DonanimIzleyici.exe"; Parameters: "--stop"; WorkingDir: "{app}"
Name: "{group}\LibreHardwareMonitor (isteğe bağlı sensörler)"; Filename: "{app}\sensors\LibreHardwareMonitor.exe"; WorkingDir: "{app}\sensors"
Name: "{group}\Kurulum ve sensör yardımı"; Filename: "{app}\Kullanim.txt"
Name: "{group}\Donanım İzleyici'yi kaldır"; Filename: "{uninstallexe}"

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "DonanimIzleyici"; Flags: deletevalue

[Run]
Filename: "schtasks.exe"; Parameters: "/Create /TN ""DonanimIzleyici"" /SC ONLOGON /RL HIGHEST /F /TR ""\""{app}\DonanimIzleyici.exe\"" --background"""; Tasks: autostart; Flags: runhidden
Filename: "schtasks.exe"; Parameters: "/Delete /TN ""DonanimIzleyici"" /F"; Tasks: not autostart; Flags: runhidden
Filename: "{app}\DonanimIzleyici.exe"; Description: "Donanım İzleyici'yi aç"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "schtasks.exe"; Parameters: "/Delete /TN ""DonanimIzleyici"" /F"; Flags: runhidden; RunOnceId: "RemoveDonanimIzleyiciTask"

[Code]
function StopMonitor(): Boolean;
var
  Launcher: String;
  ExitCode: Integer;
begin
  Launcher := ExpandConstant('{app}\DonanimIzleyici.exe');
  Result := True;
  if FileExists(Launcher) then
    Result := Exec(Launcher, '--stop', '', SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not StopMonitor() then
    Result := 'Donanım İzleyici durdurulamadı. Uygulamayı durdurup tekrar deneyin.';
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopMonitor();
  if not Result then
    MsgBox('Donanım İzleyici durdurulamadı. Uygulamayı durdurup tekrar deneyin.', mbError, MB_OK);
end;
