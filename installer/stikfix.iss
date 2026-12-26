; Stikfix Windows installer (Inno Setup 6, Pascal Script)
; Version is injected by the build orchestrator: ISCC /DAppVersion=<v> installer\stikfix.iss
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

; The ID comes from .keys/extension-id.txt: /DExtId=<id>, also set by the orchestrator.
#ifndef ExtId
  #error ExtId is not set. Build with: npm run build:installer
#endif
; The ID up to 1.7.1. Browsers treat it as a different extension; it must not stay beside the new one.
#define RetiredExtId "ccdfmbhdcafhmnnnfjpbhgebfkfgjgca"
#define UpdateUrl "https://github.com/omernesh/stikfix/releases/latest/download/update.xml"

[Setup]
AppId={{8F3A6C21-4B7E-4E2A-9D1F-2C5B7A9E3D64}
AppName=Stikfix
AppVerName=Stikfix {#AppVersion}
AppVersion={#AppVersion}
AppPublisher=Omer Nesher
VersionInfoVersion={#AppVersion}
VersionInfoProductName=Stikfix
VersionInfoProductTextVersion={#AppVersion}
InfoBeforeFile=before-install.txt
DefaultDirName={autopf}\Stikfix
DefaultGroupName=Stikfix
; Up to 1.9.0 no name was set, and Windows showed the folder as "(Default)".
UsePreviousGroup=no
DisableProgramGroupPage=yes
PrivilegesRequired=admin
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=..\public\icon\stikfix.ico
UninstallDisplayIcon={app}\stikfix-host.exe
OutputDir=..\dist\installer
OutputBaseFilename=stikfix-setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes

[Types]
Name: "full";   Description: "Complete installation (recommended)"
Name: "custom"; Description: "Custom installation"; Flags: iscustom

[Components]
Name: "host";        Description: "Stikfix host (required)";      Types: full custom; Flags: fixed
Name: "ext";         Description: "Browser extension (auto-install)"; Types: full custom
Name: "ext\chrome";  Description: "Google Chrome";                Types: full custom
Name: "ext\edge";    Description: "Microsoft Edge";               Types: full custom
Name: "ext\brave";   Description: "Brave";                        Types: full custom

[Tasks]
Name: "startup";     Description: "Run the Stikfix host automatically when I sign in to Windows"; GroupDescription: "Startup:"
Name: "desktopicon"; Description: "Create a desktop shortcut";    GroupDescription: "Shortcuts:"
Name: "claudeskill"; Description: "Install the review-notes skill for Claude Code (all projects)"; GroupDescription: "AI agent:"

[Files]
Source: "..\dist\sea\stikfix-host.exe"; DestDir: "{app}"; Components: host; Flags: ignoreversion
; The extension as a folder, for browsers that refuse the policy install. The
; extension reloads itself when an update replaces these files.
Source: "..\.output\chrome-mv3\*";    DestDir: "{app}\extension"; Components: ext; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\public\icon\stikfix.ico";   DestDir: "{app}"; Flags: ignoreversion
; Reference copy of the review-notes agent skill, always shipped to {app}.
Source: "..\skill\SKILL.md";            DestDir: "{app}"; Flags: ignoreversion
; User-level install so every Claude Code project can run "read my notes" (task-gated, default on).
Source: "..\skill\SKILL.md";            DestDir: "{%USERPROFILE}\.claude\skills\review-notes"; Flags: ignoreversion; Tasks: claudeskill

[InstallDelete]
; Built file names change between versions.
Type: filesandordirs; Name: "{app}\extension"
; Shipped up to 1.7.1, but nothing used it: browsers download the extension.
Type: files; Name: "{app}\stikfix.crx"
; The Start menu folder up to 1.9.0. Another program may use the same one, so only our entries go.
Type: files; Name: "{commonprograms}\(Default)\Stikfix Host.lnk"
Type: files; Name: "{commonprograms}\(Default)\Stikfix Health Check.lnk"
Type: files; Name: "{commonprograms}\(Default)\Uninstall Stikfix.lnk"
Type: dirifempty; Name: "{commonprograms}\(Default)"
; Up to 1.9.0 the host made a second desktop shortcut, without the icon.
Type: files; Name: "{userdesktop}\Stikfix Host.lnk"
; Unticked in an update: setup itself only leaves out the icon, it does not remove the old one.
Type: files; Name: "{autodesktop}\Stikfix Host.lnk"; Tasks: not desktopicon

[Icons]
Name: "{group}\Stikfix Host";         Filename: "{sys}\wscript.exe"; Parameters: "//Nologo ""{%USERPROFILE}\.local\share\stikfix\stikfix-host.vbs"""; IconFilename: "{app}\stikfix.ico"
Name: "{group}\Stikfix Health Check"; Filename: "{cmd}"; Parameters: "/k ""{app}\stikfix-host.exe"" doctor"; IconFilename: "{app}\stikfix.ico"
Name: "{group}\Uninstall Stikfix";    Filename: "{uninstallexe}"
Name: "{autodesktop}\Stikfix Host";   Filename: "{sys}\wscript.exe"; Parameters: "//Nologo ""{%USERPROFILE}\.local\share\stikfix\stikfix-host.vbs"""; IconFilename: "{app}\stikfix.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\stikfix-host.exe"; Parameters: "register --root ""{code:GetNotesRoot}"" --host-exe ""{app}\stikfix-host.exe"" {code:StartupArg}"; Flags: runhidden waituntilterminated; StatusMsg: "Registering Stikfix host..."; Components: host
; Start the host immediately so it's running the moment setup finishes (no manual
; step, no reboot). Launches the hidden VBS (created by register above) which runs
; `stikfix-host.exe serve` windowless. /startup keeps it from showing its "host is running" box, which would
; stand in front of the "Next steps" page. That page has the health check.
Filename: "{sys}\wscript.exe"; Parameters: "//Nologo ""{%USERPROFILE}\.local\share\stikfix\stikfix-host.vbs"" /startup"; Flags: nowait runhidden; StatusMsg: "Starting Stikfix host..."; Components: host

[UninstallRun]
Filename: "{app}\stikfix-host.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "StikfixTeardown"

[Messages]
; The last box of the uninstaller. A hand-loaded extension is out of its reach.
UninstalledAll=%1 was successfully removed from your computer.%n%nIf you loaded the extension by hand, also remove it on the extensions page of your browser.%n%nThen restart your browser. Until then the Stikfix icon can still be there, but it does not work any more.

[Code]
var
  NotesPage: TInputDirWizardPage;
  VerifyPage: TOutputMsgMemoWizardPage;
  ComponentDefaultsApplied: Boolean;

function ExeExistsIn(const Base, SubPath: String): Boolean;
begin
  Result := (Base <> '') and FileExists(AddBackslash(Base) + SubPath);
end;

{ Best-effort: stop any running host so its exe can be overwritten or deleted. Nonzero
  result (not running) is fine and ignored. Setup and uninstall are elevated, so they can. }
procedure StopHost();
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM stikfix-host.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

{ Whether the account that approved the administrator prompt is the one that started setup.
  Setup registers the host, autostart and the notes folder for the account it runs as. On a
  Windows account without administrator rights that is the other person's. When this cannot
  be found out, setup goes on. }
function RunsAsStarter(): Boolean;
var
  Account: String;
  ResultCode: Integer;
begin
  Account := GetEnv('USERDOMAIN') + '\' + GetEnv('USERNAME');
  ResultCode := -1;
  try
    if not ExecAsOriginalUser(ExpandConstant('{sys}\cmd.exe'),
         '/d /c "if /i "%USERDOMAIN%\%USERNAME%"=="' + Account + '" (exit 0) else (exit 77)"',
         '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      ResultCode := -1;
  except
    ResultCode := -1;
  end;
  Log('Account check: ' + IntToStr(ResultCode));
  Result := ResultCode <> 77;
end;

function InitializeSetup(): Boolean;
begin
  { Silent updates go on as before: they answer Yes. }
  Result := RunsAsStarter() or (SuppressibleMsgBox(
    'Setup is running as another Windows account: ' + GetUserNameString() + '.' + #13#10 + #13#10
    + 'Stikfix would be set up for that account, not for yours. You can use this command instead. '
    + 'It needs Node.js but no administrator rights:' + #13#10 + #13#10
    + 'npx --yes stikfix@latest init' + #13#10 + #13#10
    + 'Install for ' + GetUserNameString() + ' anyway?',
    mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDYES) = IDYES);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopHost();
  Result := '';
end;

{ Chrome and Edge ignore the policy on PCs that no company manages, which is most of them.
  Setup cannot see that, so it always says what to do then. }
function NextSteps(): String;
begin
  Result := '';
  if WizardIsComponentSelected('ext') then
    Result := 'Next: restart your browser. The Stikfix extension should appear by itself.' + #13#10 + #13#10
      + 'If it does not, your browser refused the automatic install. That is normal on PCs that '
      + 'are not managed by a company. Load the extension once by hand:' + #13#10
      + '1. Open chrome://extensions, edge://extensions or brave://extensions.' + #13#10
      + '2. Turn on Developer mode, and leave it on.' + #13#10
      + '3. Click "Load unpacked" and pick this folder:' + #13#10
      + ExpandConstant('{app}\extension') + #13#10 + #13#10;
end;

{ Run the doctor health check and surface its output on the Verification page. }
procedure RunDoctorIntoMemo();
var
  TmpFile: String;
  Output: AnsiString;
  ResultCode: Integer;
begin
  { The host was just launched (async, nowait) by the [Run] VBS. Give it a moment
    to bind + write its port file before doctor probes GET /status, so the
    health check reflects the running host instead of racing its startup. }
  Sleep(2500);
  TmpFile := ExpandConstant('{tmp}\stikfix-doctor.txt');
  { cmd /c needs ONE outer quote pair wrapping the whole command, with each
    spaced path quoted inside it: /c ""<exe>" doctor > "<tmp>" 2>&1". Without the
    outer pair, cmd.exe strips the leading+trailing quote (cmd /?) and the spaced
    "C:\Program Files\Stikfix\..." path breaks → the memo came back empty. }
  if Exec(ExpandConstant('{cmd}'),
       '/c ""' + ExpandConstant('{app}\stikfix-host.exe') + '" doctor > "' + TmpFile + '" 2>&1"',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    if LoadStringFromFile(TmpFile, Output) then
      VerifyPage.RichEditViewer.Text := NextSteps() + 'Post-install health check:' + #13#10 + #13#10 + Output
    else
      VerifyPage.RichEditViewer.Text := NextSteps() + 'Post-install health check:' + #13#10 + #13#10
        + '(The health check ran but its output could not be read.)';
  end
  else
    VerifyPage.RichEditViewer.Text := NextSteps() + 'Post-install health check:' + #13#10 + #13#10
      + 'Could not launch the Stikfix host for verification.' + #13#10
      + 'You can run it manually later from the Start Menu (Stikfix Health Check).';
end;

function ChromeInstalled(): Boolean;
begin
  Result := ExeExistsIn(ExpandConstant('{pf}'), 'Google\Chrome\Application\chrome.exe')
    or ExeExistsIn(ExpandConstant('{pf32}'), 'Google\Chrome\Application\chrome.exe')
    or ExeExistsIn(ExpandConstant('{localappdata}'), 'Google\Chrome\Application\chrome.exe');
end;

function EdgeInstalled(): Boolean;
begin
  Result := ExeExistsIn(ExpandConstant('{pf}'), 'Microsoft\Edge\Application\msedge.exe')
    or ExeExistsIn(ExpandConstant('{pf32}'), 'Microsoft\Edge\Application\msedge.exe')
    or ExeExistsIn(ExpandConstant('{localappdata}'), 'Microsoft\Edge\Application\msedge.exe');
end;

function BraveInstalled(): Boolean;
begin
  Result := ExeExistsIn(ExpandConstant('{pf}'), 'BraveSoftware\Brave-Browser\Application\brave.exe')
    or ExeExistsIn(ExpandConstant('{pf32}'), 'BraveSoftware\Brave-Browser\Application\brave.exe')
    or ExeExistsIn(ExpandConstant('{localappdata}'), 'BraveSoftware\Brave-Browser\Application\brave.exe');
end;

procedure InitializeWizard();
var
  StoredNotesRoot: String;
begin
  NotesPage := CreateInputDirPage(
    wpSelectTasks,
    'Default notes folder',
    'You can leave this as it is.',
    'You choose your project folder later: Stikfix asks for it with the first note on each site. This folder is only the default.',
    False,
    '');
  NotesPage.Add('');
  { Restore the previously-chosen notes folder so a (silent) re-install/update
    does not reset it to the default. Falls back to the default when unset. }
  if RegQueryStringValue(HKLM, 'Software\Stikfix', 'NotesRoot', StoredNotesRoot)
     and (StoredNotesRoot <> '') then
    NotesPage.Values[0] := StoredNotesRoot
  else
    NotesPage.Values[0] := ExpandConstant('{userdocs}\stikfix-notes');

  VerifyPage := CreateOutputMsgMemoPage(
    wpInstalling,
    'Next steps',
    'How to get the extension, and a health check',
    'Read the next steps below, then click Next to finish.',
    '');
end;

procedure CurPageChanged(CurPageID: Integer);
var
  Sel: String;
begin
  { First time the components page shows, pre-select ext sub-components only for
    installed browsers (uncheck absent ones). '*' resets all selections first;
    the fixed 'host' component stays selected regardless. Guarded so a user's
    manual edits are respected if they navigate back to this page. }
  if (CurPageID = wpSelectComponents) and (not ComponentDefaultsApplied) then
  begin
    Sel := '*host';
    if ChromeInstalled() then Sel := Sel + ',ext\chrome';
    if EdgeInstalled() then Sel := Sel + ',ext\edge';
    if BraveInstalled() then Sel := Sel + ',ext\brave';
    WizardSelectComponents(Sel);
    ComponentDefaultsApplied := True;
  end;

  { When the Verification page appears (after install + host registration), run doctor. }
  if (VerifyPage <> nil) and (CurPageID = VerifyPage.ID) then
    RunDoctorIntoMemo();

  { The last page repeats what to do now. Its own text sends people to the desktop icon,
    which only starts the host, and that is running already. }
  if (CurPageID = wpFinished) and WizardIsComponentSelected('ext') then
  begin
    WizardForm.FinishedLabel.Caption := NextSteps();
    WizardForm.FinishedLabel.Height := WizardForm.FinishedPage.Height - WizardForm.FinishedLabel.Top;
  end;
end;

function GetNotesRoot(Value: String): String;
begin
  Result := NotesPage.Values[0];
end;

function StartupArg(Value: String): String;
begin
  if WizardIsTaskSelected('startup') then
    Result := '--startup'
  else
    Result := '--no-startup';
end;

{ Force-install entries look like <extension id>;<update url>. }
function IsEntryFor(const Data, Id: String): Boolean;
begin
  Result := Copy(Data, 1, Length(Id) + 1) = Id + ';';
end;

{ Force-install our extension and leave other entries alone. The entry of the retired ID is overwritten in place, so
  the numbering of the list keeps no gap. }
procedure WriteForcelistPolicy(RootKey: Integer; const SubKey: String);
var
  Names: TArrayOfString;
  I, MaxN, Code: Integer;
  Data, NewData: String;
  Listed: Boolean;
begin
  NewData := '{#ExtId}' + ';' + '{#UpdateUrl}';

  { Ensure the key exists. }
  if not RegKeyExists(RootKey, SubKey) then
  begin
    if not RegWriteStringValue(RootKey, SubKey, '', '') then
      Exit;
    { Remove the placeholder default value we just created (best-effort). }
    RegDeleteValue(RootKey, SubKey, '');
  end;

  MaxN := 0;
  Listed := False;
  if RegGetValueNames(RootKey, SubKey, Names) then
  begin
    for I := 0 to GetArrayLength(Names) - 1 do
    begin
      Code := StrToIntDef(Names[I], -1);
      if Code > MaxN then
        MaxN := Code;
      if RegQueryStringValue(RootKey, SubKey, Names[I], Data) and IsEntryFor(Data, '{#ExtId}') then
        Listed := True;
    end;
    for I := 0 to GetArrayLength(Names) - 1 do
    begin
      if (not Listed) and RegQueryStringValue(RootKey, SubKey, Names[I], Data)
        and IsEntryFor(Data, '{#RetiredExtId}') then
        Listed := RegWriteStringValue(RootKey, SubKey, Names[I], NewData);
    end;
  end;

  if not Listed then
    RegWriteStringValue(RootKey, SubKey, IntToStr(MaxN + 1), NewData);
end;

{ Remove the entry of one extension ID and leave everything else in the list. }
procedure RemoveForcelistEntry(RootKey: Integer; const SubKey, Id: String);
var
  Names: TArrayOfString;
  I: Integer;
  Data: String;
begin
  if not RegGetValueNames(RootKey, SubKey, Names) then
    Exit;
  for I := 0 to GetArrayLength(Names) - 1 do
  begin
    if RegQueryStringValue(RootKey, SubKey, Names[I], Data) and IsEntryFor(Data, Id) then
      RegDeleteValue(RootKey, SubKey, Names[I]);
  end;
end;

{ An empty list still counts as a policy: the browser goes on saying that it is managed by an organization. }
procedure RemoveEmptyPolicy(const Browser: String);
begin
  RegDeleteKeyIfEmpty(HKLM, Browser + '\ExtensionInstallForcelist');
  RegDeleteKeyIfEmpty(HKLM, Browser);
end;

procedure RemoveFromAllBrowsers(const Id: String);
begin
  RemoveForcelistEntry(HKLM, 'Software\Policies\Google\Chrome\ExtensionInstallForcelist', Id);
  RemoveForcelistEntry(HKLM, 'Software\Policies\Microsoft\Edge\ExtensionInstallForcelist', Id);
  RemoveForcelistEntry(HKLM, 'Software\Policies\BraveSoftware\Brave\ExtensionInstallForcelist', Id);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    { Persist the chosen notes folder so a later silent update restores it as the
      default (RegWriteStringValue creates the key/value implicitly). }
    RegWriteStringValue(HKLM, 'Software\Stikfix', 'NotesRoot', GetNotesRoot(''));
    if WizardIsComponentSelected('ext\chrome') and ChromeInstalled() then
      WriteForcelistPolicy(HKLM, 'Software\Policies\Google\Chrome\ExtensionInstallForcelist');
    if WizardIsComponentSelected('ext\edge') and EdgeInstalled() then
      WriteForcelistPolicy(HKLM, 'Software\Policies\Microsoft\Edge\ExtensionInstallForcelist');
    if WizardIsComponentSelected('ext\brave') and BraveInstalled() then
      WriteForcelistPolicy(HKLM, 'Software\Policies\BraveSoftware\Brave\ExtensionInstallForcelist');
    { Also in browsers that were not selected this time. }
    RemoveFromAllBrowsers('{#RetiredExtId}');
  end;
end;

{ ---- Uninstall: remove ONLY our force-install policy values ---- }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    StopHost();
    RemoveFromAllBrowsers('{#ExtId}');
    RemoveFromAllBrowsers('{#RetiredExtId}');
    RemoveEmptyPolicy('Software\Policies\Google\Chrome');
    RemoveEmptyPolicy('Software\Policies\Microsoft\Edge');
    RemoveEmptyPolicy('Software\Policies\BraveSoftware\Brave');
  end;
end;
