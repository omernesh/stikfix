; Stikfix Windows installer (Inno Setup 6, Pascal Script)
; Version is injected by the build orchestrator: ISCC /DAppVersion=<v> installer\stikfix.iss
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

#define ExtId "ccdfmbhdcafhmnnnfjpbhgebfkfgjgca"
#define UpdateUrl "https://github.com/omernesh/stikfix/releases/latest/download/update.xml"

[Setup]
AppId={{8F3A6C21-4B7E-4E2A-9D1F-2C5B7A9E3D64}
AppName=Stikfix
AppVerName=Stikfix {#AppVersion}
AppVersion={#AppVersion}
AppPublisher=Omer Nesher
DefaultDirName={autopf}\Stikfix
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
Source: "..\dist\crx\stikfix.crx";      DestDir: "{app}"; Components: ext;  Flags: ignoreversion
; The same extension as a folder, for browsers that refuse the policy install. The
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

[Icons]
Name: "{group}\Stikfix Host";         Filename: "{sys}\wscript.exe"; Parameters: "//Nologo ""{%USERPROFILE}\.local\share\stikfix\stikfix-host.vbs"""; IconFilename: "{app}\stikfix.ico"
Name: "{group}\Stikfix Health Check"; Filename: "{cmd}"; Parameters: "/k ""{app}\stikfix-host.exe"" doctor"; IconFilename: "{app}\stikfix.ico"
Name: "{group}\Uninstall Stikfix";    Filename: "{uninstallexe}"
Name: "{autodesktop}\Stikfix Host";   Filename: "{sys}\wscript.exe"; Parameters: "//Nologo ""{%USERPROFILE}\.local\share\stikfix\stikfix-host.vbs"""; IconFilename: "{app}\stikfix.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\stikfix-host.exe"; Parameters: "register --root ""{code:GetNotesRoot}"" --host-exe ""{app}\stikfix-host.exe"" {code:StartupArg}"; Flags: runhidden waituntilterminated; StatusMsg: "Registering Stikfix host..."; Components: host
; Start the host immediately so it's running the moment setup finishes (no manual
; step, no reboot). Launches the hidden VBS (created by register above) which runs
; `stikfix-host.exe serve` windowless and shows a brief "host is running" confirmation.
Filename: "{sys}\wscript.exe"; Parameters: "//Nologo ""{%USERPROFILE}\.local\share\stikfix\stikfix-host.vbs"""; Flags: nowait runhidden; StatusMsg: "Starting Stikfix host..."; Components: host

[UninstallRun]
Filename: "{app}\stikfix-host.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "StikfixTeardown"

[Code]
var
  NotesPage: TInputDirWizardPage;
  VerifyPage: TOutputMsgMemoWizardPage;
  ComponentDefaultsApplied: Boolean;

function ExeExistsIn(const Base, SubPath: String): Boolean;
begin
  Result := (Base <> '') and FileExists(AddBackslash(Base) + SubPath);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  { Best-effort: stop any running host so its exe can be overwritten. Nonzero
    result (not running) is fine and ignored. Elevated installer can taskkill. }
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM stikfix-host.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := '';
end;

{ Run the doctor health check and surface its output on the Verification page. }
procedure RunDoctorIntoMemo();
var
  TmpFile: String;
  Output: AnsiString;
  ResultCode: Integer;
begin
  { The host was just launched (async, nowait) by the [Run] VBS. Give it a moment
    to bind + write .stikfix-port before doctor probes GET /status, so the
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
      VerifyPage.RichEditViewer.Text := 'Post-install health check:' + #13#10 + #13#10 + Output
    else
      VerifyPage.RichEditViewer.Text := 'Post-install health check:' + #13#10 + #13#10
        + '(The health check ran but its output could not be read.)';
  end
  else
    VerifyPage.RichEditViewer.Text := 'Post-install health check:' + #13#10 + #13#10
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
    'Notes folder',
    'Where should captured notes be written?',
    'Stikfix writes each note as a markdown file into this folder. Choose a location, then click Next.',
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
    'Verification',
    'Post-install health check',
    'Stikfix ran a health check after installation. Review the results below, then click Next to finish.',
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

{ Write the force-install policy value without clobbering unrelated entries. }
procedure WriteForcelistPolicy(RootKey: Integer; const SubKey: String);
var
  Names: TArrayOfString;
  I, N, MaxN, Code: Integer;
  ExistingData, NamePrefix, NewData: String;
begin
  NamePrefix := '{#ExtId}' + ';';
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
  if RegGetValueNames(RootKey, SubKey, Names) then
  begin
    for I := 0 to GetArrayLength(Names) - 1 do
    begin
      if RegQueryStringValue(RootKey, SubKey, Names[I], ExistingData) then
      begin
        { Idempotent: our extension is already force-listed. }
        if (Length(ExistingData) >= Length(NamePrefix))
          and (Copy(ExistingData, 1, Length(NamePrefix)) = NamePrefix) then
          Exit;
      end;
      { Track the max integer-named value. }
      Code := StrToIntDef(Names[I], -1);
      if Code > MaxN then
        MaxN := Code;
    end;
  end;

  N := MaxN + 1;
  RegWriteStringValue(RootKey, SubKey, IntToStr(N), NewData);
end;

{ Versions up to 1.7.1 carry no update URL of their own, so the browser never
  updates them: the URL in the forcelist is only used for the first install.
  This makes the browser use that URL for updates too. }
procedure WriteUpdateOverride(RootKey: Integer; const PolicyKey: String);
begin
  { ExtensionSettings can also be one JSON value, set by an administrator. A key of
    the same name would compete with it, so leave that setup alone. }
  if RegValueExists(RootKey, PolicyKey, 'ExtensionSettings') then
    Exit;
  RegWriteDWordValue(RootKey, PolicyKey + '\ExtensionSettings\{#ExtId}', 'override_update_url', 1);
end;

procedure RemoveUpdateOverride(RootKey: Integer; const PolicyKey: String);
begin
  RegDeleteValue(RootKey, PolicyKey + '\ExtensionSettings\{#ExtId}', 'override_update_url');
  RegDeleteKeyIfEmpty(RootKey, PolicyKey + '\ExtensionSettings\{#ExtId}');
  RegDeleteKeyIfEmpty(RootKey, PolicyKey + '\ExtensionSettings');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    { Persist the chosen notes folder so a later silent update restores it as the
      default (RegWriteStringValue creates the key/value implicitly). }
    RegWriteStringValue(HKLM, 'Software\Stikfix', 'NotesRoot', GetNotesRoot(''));
    if WizardIsComponentSelected('ext\chrome') and ChromeInstalled() then
    begin
      WriteForcelistPolicy(HKLM, 'Software\Policies\Google\Chrome\ExtensionInstallForcelist');
      WriteUpdateOverride(HKLM, 'Software\Policies\Google\Chrome');
    end;
    if WizardIsComponentSelected('ext\edge') and EdgeInstalled() then
    begin
      WriteForcelistPolicy(HKLM, 'Software\Policies\Microsoft\Edge\ExtensionInstallForcelist');
      WriteUpdateOverride(HKLM, 'Software\Policies\Microsoft\Edge');
    end;
    if WizardIsComponentSelected('ext\brave') and BraveInstalled() then
    begin
      WriteForcelistPolicy(HKLM, 'Software\Policies\BraveSoftware\Brave\ExtensionInstallForcelist');
      WriteUpdateOverride(HKLM, 'Software\Policies\BraveSoftware\Brave');
    end;
  end;
end;

{ ---- Uninstall: remove ONLY our force-install policy values ---- }
procedure RemoveOurForcelistPolicy(RootKey: Integer; const SubKey: String);
var
  Names: TArrayOfString;
  I: Integer;
  ExistingData, NamePrefix: String;
begin
  NamePrefix := '{#ExtId}' + ';';
  if not RegKeyExists(RootKey, SubKey) then
    Exit;
  if RegGetValueNames(RootKey, SubKey, Names) then
  begin
    for I := 0 to GetArrayLength(Names) - 1 do
    begin
      if RegQueryStringValue(RootKey, SubKey, Names[I], ExistingData) then
      begin
        if (Length(ExistingData) >= Length(NamePrefix))
          and (Copy(ExistingData, 1, Length(NamePrefix)) = NamePrefix) then
          RegDeleteValue(RootKey, SubKey, Names[I]);
      end;
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    RemoveOurForcelistPolicy(HKLM, 'Software\Policies\Google\Chrome\ExtensionInstallForcelist');
    RemoveUpdateOverride(HKLM, 'Software\Policies\Google\Chrome');
    RemoveOurForcelistPolicy(HKLM, 'Software\Policies\Microsoft\Edge\ExtensionInstallForcelist');
    RemoveUpdateOverride(HKLM, 'Software\Policies\Microsoft\Edge');
    RemoveOurForcelistPolicy(HKLM, 'Software\Policies\BraveSoftware\Brave\ExtensionInstallForcelist');
    RemoveUpdateOverride(HKLM, 'Software\Policies\BraveSoftware\Brave');
  end;
end;
