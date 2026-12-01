; Inno Setup 6 script for fClipo
#define AppName "fClipo"
#define AppVer "1.2.0"

[Setup]
AppId={{8F3C6A1E-6B7D-4C2A-9E51-F0C11B0A1E77}
AppName={#AppName}
AppVersion={#AppVer}
AppPublisher=fClipo
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=dist
OutputBaseFilename=fClipo_Setup_{#AppVer}
SetupIconFile=assets\fClipo.ico
UninstallDisplayIcon={app}\fClipo.exe
WizardStyle=modern
WizardImageFile=assets\wizard.bmp
WizardSmallImageFile=assets\wizard_small.bmp
Compression=lzma2/ultra64
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes

[Languages]
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "dist\fClipo\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\fClipo.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\fClipo.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\fClipo.exe"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
