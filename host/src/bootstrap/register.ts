/**
 * Native-messaging manifest writer, per-OS path resolver, Windows registry
 * registration, uninstall enumerator, and desktop launcher creator for stikfix.
 *
 * Node builtins only — no WXT, no Chrome imports.
 *
 * Security:
 * - T-09-02: buildManifest resolves an ABSOLUTE path (Pitfall 4)
 * - T-09-03: Windows registry writes use HKCU (Pitfall 5), execFileSync (never exec)
 * - T-09-05: enumerateArtifacts lists every init-created artifact (ONB-05)
 * - Launcher shortcut: execFile(powershell, [argArray]) — NEVER exec or shell interpolation
 *
 * Analog: host/src/config.ts (mkdirSync/writeFileSync/existsSync/rmSync patterns)
 */

import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { isInsideDir } from '../security.js';
import { trayScriptPath } from '../tray.js';

// The native host name — must match the manifest JSON `name` field and the
// value passed to chrome.runtime.sendNativeMessage in background.ts.
const NATIVE_HOST_NAME = 'com.stikfix.host';
const MANIFEST_FILENAME = `${NATIVE_HOST_NAME}.json`;
// On Windows the Firefox manifest shares the stikfix data dir with the Chrome
// one, so it needs a distinct filename to avoid clobbering the Chrome manifest.
// (On macOS/Linux Firefox uses a separate Mozilla dir, so this filename only
// differs the win32 on-disk JSON; the registry value points straight at it.)
const FIREFOX_MANIFEST_FILENAME = `${NATIVE_HOST_NAME}.firefox.json`;

// Native-messaging launcher wrapper file names. On Windows, Chrome launches the
// native host via CreateProcess, which cannot execute a .cjs directly — so the
// manifest must point at a wrapper that runs `node <abs cjs>`.
const NATIVE_WRAPPER_WIN = `${NATIVE_HOST_NAME}.bat`;
const NATIVE_WRAPPER_NIX = `${NATIVE_HOST_NAME}.sh`;
// Firefox wrapper file names — MUST be distinct from the Chrome wrapper. On
// Windows both browsers share the stikfix data dir, so a shared wrapper file
// would be deleted by a Firefox uninstall and break a co-installed Chrome whose
// manifest still references that absolute path (cross-browser regression). The
// suffix mirrors FIREFOX_MANIFEST_FILENAME so manifest+wrapper stay paired.
const NATIVE_WRAPPER_WIN_FIREFOX = `${NATIVE_HOST_NAME}.firefox.bat`;
const NATIVE_WRAPPER_NIX_FIREFOX = `${NATIVE_HOST_NAME}.firefox.sh`;

// Chrome/Edge registry key prefixes (Windows HKCU — Pitfall 5: never HKLM)
const REG_CHROME_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`;
const REG_EDGE_KEY = `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`;
// Firefox registry key prefix (Windows HKCU — same HKCU rule as Chrome/Edge)
const REG_FIREFOX_KEY = `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`;

// Target browser family. 'chrome' covers Chrome + Edge (Chromium, identical
// native-messaging contract); 'firefox' uses the Mozilla manifest shape + paths.
export type TargetBrowser = 'chrome' | 'firefox';

// The default add-on id used by the Firefox path. Must match
// browser_specific_settings.gecko.id in wxt.config.ts and the
// allowed_extensions entry in the Firefox native-messaging manifest.
export const DEFAULT_GECKO_ID = 'stikfix@stikfix.com';

// Config file location (read by native host at startup)
const CONFIG_DIR = (home: string) => join(home, '.config', 'stikfix');
const CONFIG_PATH = (home: string) => join(CONFIG_DIR(home), 'config.json');

// Launcher file names used across functions
const LAUNCHER_BATCH_FILENAME = 'stikfix-host.bat';
const LAUNCHER_VBS_FILENAME = 'stikfix-host.vbs';
const LAUNCHER_LNK_FILENAME = 'Stikfix Host.lnk';
const LAUNCHER_COMMAND_FILENAME = 'stikfix-host.command';
const LAUNCHER_DESKTOP_FILENAME = 'stikfix-host.desktop';
const LAUNCHER_SH_FILENAME = 'stikfix-host.sh';

// ---------------------------------------------------------------------------
// nativeManifestPath — per-OS path resolver
// ---------------------------------------------------------------------------

/**
 * Return the absolute path where the native-messaging manifest JSON should
 * be written for the given platform and home directory.
 *
 * Paths verified via Chrome + Edge native-messaging docs (RESEARCH Pattern 4):
 *   darwin: ~/Library/App Support/Google/Chrome/NativeMessagingHosts/
 *   linux:  ~/.config/google-chrome/NativeMessagingHosts/
 *   win32:  ~/.local/share/stikfix/  (manifest only; registry key written separately)
 */
export function nativeManifestPath(
  plat: NodeJS.Platform = process.platform,
  home: string = homedir(),
  browser: TargetBrowser = 'chrome',
): string {
  if (browser === 'firefox') {
    switch (plat) {
      case 'darwin':
        return join(
          home,
          'Library',
          'Application Support',
          'Mozilla',
          'NativeMessagingHosts',
          MANIFEST_FILENAME,
        );
      case 'linux':
        return join(home, '.mozilla', 'native-messaging-hosts', MANIFEST_FILENAME);
      case 'win32':
        // Windows: the manifest JSON lives on disk in the stikfix data dir
        // (same place as the Chrome one would, but a distinct filename via the
        // firefox suffix so both can coexist); the registry key points at it.
        return join(home, '.local', 'share', 'stikfix', FIREFOX_MANIFEST_FILENAME);
      default:
        throw new Error(`Unsupported platform: ${plat}`);
    }
  }

  switch (plat) {
    case 'darwin':
      return join(
        home,
        'Library',
        'Application Support',
        'Google',
        'Chrome',
        'NativeMessagingHosts',
        MANIFEST_FILENAME,
      );
    case 'linux':
      return join(home, '.config', 'google-chrome', 'NativeMessagingHosts', MANIFEST_FILENAME);
    case 'win32':
      return join(home, '.local', 'share', 'stikfix', MANIFEST_FILENAME);
    default:
      throw new Error(`Unsupported platform: ${plat}`);
  }
}

/** Edge's own manifest on macOS and Linux; on Windows its registry key shares Chrome's file. */
export function edgeManifestPath(plat: NodeJS.Platform, home: string): string | null {
  if (plat === 'win32') return null;
  const profile = plat === 'darwin'
    ? join(home, 'Library', 'Application Support', 'Microsoft Edge')
    : join(home, '.config', 'microsoft-edge');
  return join(profile, 'NativeMessagingHosts', MANIFEST_FILENAME);
}

// ---------------------------------------------------------------------------
// Starting node on macOS and Linux
// ---------------------------------------------------------------------------

/**
 * Places of the Node.js that is running now. A program started from the desktop often has a
 * shorter PATH than a terminal and does not find `node` by name. The entry in PATH comes
 * first: Homebrew's survives an upgrade, while the real path has the version in it.
 */
function nodePaths(execPath = process.execPath, pathVar = process.env['PATH'] ?? ''): string[] {
  const inPath = pathVar
    .split(':')
    .filter((dir) => dir.startsWith('/'))
    .map((dir) => join(dir, 'node'))
    .find((file) => {
      try {
        return realpathSync(file) === realpathSync(execPath);
      } catch {
        return false;
      }
    });
  return [...new Set([...(inPath ? [inPath] : []), execPath])];
}

/** Shell lines that run `args` with the first Node.js that is still there, else `node`. */
export function nodeLaunchLines(args: string, paths: string[] = nodePaths()): string[] {
  const quoted = paths.map((path) => `'${path.replace(/'/g, `'\\''`)}'`).join(' ');
  return [
    `for node in ${quoted}; do`,
    `  [ -x "$node" ] && exec "$node" ${args}`,
    'done',
    `exec node ${args}`,
  ];
}

// ---------------------------------------------------------------------------
// nativeWrapperPath / writeNativeWrapper — native-messaging launcher wrapper
// ---------------------------------------------------------------------------

/**
 * Return the path of the native-messaging launcher wrapper, in the SAME
 * directory as the manifest. On win32 a .bat, otherwise a .sh.
 */
export function nativeWrapperPath(
  plat: NodeJS.Platform = process.platform,
  home: string = homedir(),
  browser: TargetBrowser = 'chrome',
): string {
  const dir = dirname(nativeManifestPath(plat, home, browser));
  const winName = browser === 'firefox' ? NATIVE_WRAPPER_WIN_FIREFOX : NATIVE_WRAPPER_WIN;
  const nixName = browser === 'firefox' ? NATIVE_WRAPPER_NIX_FIREFOX : NATIVE_WRAPPER_NIX;
  return join(dir, plat === 'win32' ? winName : nixName);
}

/**
 * Write the per-OS launcher wrapper that runs `node <abs cjs>`, returning its
 * path. Chrome's CreateProcess (Windows) cannot execute a .cjs directly; the
 * manifest must point at this wrapper instead of the raw .cjs.
 *
 * Security: `abs` is a developer-controlled absolute path (no user input);
 * this is a file write, not exec — no injection vector.
 */
export function writeNativeWrapper(
  hostBinPath: string,
  plat: NodeJS.Platform = process.platform,
  home: string = homedir(),
  browser: TargetBrowser = 'chrome',
): string {
  const wrapperPath = nativeWrapperPath(plat, home, browser);
  mkdirSync(dirname(wrapperPath), { recursive: true });
  const abs = resolve(hostBinPath);

  if (plat === 'win32') {
    const content = `@echo off\r\n"node" "${abs}" %*\r\n`;
    writeFileSync(wrapperPath, content, { encoding: 'utf8' });
  } else {
    const content = ['#!/bin/sh', ...nodeLaunchLines(`"${abs}" "$@"`), ''].join('\n');
    writeFileSync(wrapperPath, content, { encoding: 'utf8', mode: 0o755 });
  }

  return wrapperPath;
}

// ---------------------------------------------------------------------------
// launcherDir — where launcher files are stored (alongside the manifest on win32)
// ---------------------------------------------------------------------------

/**
 * Return the directory where launcher files (batch, .command, .desktop) are written.
 * On win32: ~/.local/share/stikfix/ (same dir as the manifest)
 * On darwin/linux: ~/.config/stikfix/
 */
export function launcherDir(
  plat: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (plat === 'win32') {
    return join(home, '.local', 'share', 'stikfix');
  }
  return join(home, '.config', 'stikfix');
}

// ---------------------------------------------------------------------------
// launcherPaths — per-OS launcher file paths
// ---------------------------------------------------------------------------

export interface LauncherPaths {
  /** Primary launcher file (batch on win32, .command on darwin, .sh on linux) */
  launcher: string;
  /** Desktop shortcut (.lnk on win32, absent on other platforms) */
  shortcut: string | null;
  /** .desktop entry (linux only) */
  desktopEntry: string | null;
}

/**
 * Return the expected paths of all launcher files for the given platform.
 * These paths are used by both createLauncherFiles and enumerateArtifacts.
 */
export function getLauncherPaths(
  plat: NodeJS.Platform = process.platform,
  home: string = homedir(),
): LauncherPaths {
  const dir = launcherDir(plat, home);

  if (plat === 'win32') {
    return {
      launcher: join(dir, LAUNCHER_BATCH_FILENAME),
      shortcut: join(home, 'Desktop', LAUNCHER_LNK_FILENAME),
      desktopEntry: null,
    };
  }

  if (plat === 'darwin') {
    return {
      launcher: join(dir, LAUNCHER_COMMAND_FILENAME),
      shortcut: null,
      desktopEntry: null,
    };
  }

  // linux
  return {
    launcher: join(dir, LAUNCHER_SH_FILENAME),
    shortcut: null,
    desktopEntry: join(home, '.local', 'share', 'applications', LAUNCHER_DESKTOP_FILENAME),
  };
}

// ---------------------------------------------------------------------------
// buildManifest — manifest object builder
// ---------------------------------------------------------------------------

/** Regex: exactly 32 lowercase a-p characters (Chrome extension ID alphabet) */
const EXT_ID_RE = /^[a-p]{32}$/;

/**
 * Regex: a Firefox/gecko add-on id. Firefox accepts either an email-style id
 * (`name@domain`) or a UUID in braces; stikfix ships the email-style id
 * `stikfix@stikfix.com`. We validate the `local@domain` shape (no spaces,
 * a single @, a dot-bearing domain) rather than the Chrome a-p alphabet.
 */
const GECKO_ID_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Build a native-messaging manifest object for the given extension identity
 * and host binary path.
 *
 * - hostBinPath is resolved to an ABSOLUTE path (Pitfall 4).
 * - browser 'chrome' (default): `extensionId` must be exactly 32 lowercase a-p
 *   chars; emits `allowed_origins: ["chrome-extension://<id>/"]`.
 * - browser 'firefox': `extensionId` is the gecko add-on id (e.g.
 *   `stikfix@stikfix.com`); emits `allowed_extensions: [<gecko-id>]`.
 *   Firefox rejects a manifest carrying `allowed_origins`, so the two shapes
 *   are mutually exclusive.
 */
export function buildManifest(
  extensionId: string,
  hostBinPath: string,
  browser: TargetBrowser = 'chrome',
): object {
  const absPath = resolve(hostBinPath);

  if (browser === 'firefox') {
    if (!GECKO_ID_RE.test(extensionId)) {
      throw new Error(
        `Invalid Firefox add-on id "${extensionId}": must be a gecko id like "name@domain.tld".`
      );
    }
    return {
      name: NATIVE_HOST_NAME,
      description: 'stikfix native messaging host',
      path: absPath,
      type: 'stdio',
      allowed_extensions: [extensionId],
    };
  }

  if (!EXT_ID_RE.test(extensionId)) {
    throw new Error(
      `Invalid extension ID "${extensionId}": must be exactly 32 lowercase a-p characters.`
    );
  }

  return {
    name: NATIVE_HOST_NAME,
    description: 'stikfix native messaging host',
    path: absPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  };
}

// ---------------------------------------------------------------------------
// writeManifest — write manifest JSON to disk
// ---------------------------------------------------------------------------

/**
 * Write the manifest object to `manifestPath`, creating parent directories
 * if needed. Mode 0o644 (non-credential — readable by Chrome process).
 *
 * Analog: ensureNotesDir (mkdirSync recursive) + writeTokenFile pattern.
 */
export function writeManifest(manifest: object, manifestPath: string): void {
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), {
    encoding: 'utf8',
    mode: 0o644,
  });
}

// ---------------------------------------------------------------------------
// createLauncherFiles — per-OS desktop launcher for the HTTP host
// ---------------------------------------------------------------------------

export interface LauncherOptions {
  /** Absolute path to the host entry JS (e.g. dist/host/src/index.js) */
  hostEntryPath: string;
  /** Absolute path to the project root folder */
  root: string;
  /** HTTP port the host should use (or undefined to let host auto-scan) */
  port?: number;
  /** Absolute path to the 128px icon PNG (used for Windows .lnk shortcut) */
  iconPath?: string;
  /**
   * Absolute path to the standalone single-executable host (stikfix-host.exe).
   * When set, the launcher runs `"<hostExe>" serve --root "<root>"` instead of
   * `"node" "<hostEntryPath>" --root "<root>"`. Absent (npx/node install) →
   * exact prior `node hostEntry` launcher behavior.
   */
  hostExe?: string;
  plat?: NodeJS.Platform;
  home?: string;
}

export interface LauncherResult {
  /** Paths of files successfully written */
  written: string[];
  /** Non-fatal warnings (e.g. shortcut creation failed) */
  warnings: string[];
}

/** Written next to the launcher on every start: when, and whether it worked. */
const LAUNCH_LOG_FILENAME = 'stikfix-launch.log';

/**
 * Build the VBScript that starts the host with no console window.
 *
 * Run by hand it confirms the result in a dialog. Run at sign-in (`/startup`) it
 * never shows one: the user cannot act on it there, and the extension already
 * reports a missing host when a note is sent. The outcome goes to a log instead.
 *
 * `On Error Resume Next` matters: without it any failure (host exe missing, port
 * file empty because the host is just writing it) pops up a raw script error.
 */
export function buildLauncherVbs(opts: {
  hostEntry: string;
  hostExe?: string;
  root: string;
  port?: number;
}): string {
  // VBS string-literal escaping: a literal " is doubled ("").
  const vq = (s: string) => s.replace(/"/g, '""');
  const portArg = opts.port !== undefined ? ` --port ${opts.port}` : '';
  // The hidden-launch line (window style 0).
  //
  // exe mode runs the ABSOLUTE exe path DIRECTLY via sh.Run — NOT through
  // `cmd /c`. Reason: `cmd /c "<quoted exe>" ... "<quoted root>"` starts and
  // ends with a quote, so cmd.exe strips the outer pair (documented in
  // `cmd /?`) and mangles the spaced "C:\Program Files\..." path → the host
  // never starts. WScript.Shell.Run parses the quoted exe path correctly.
  //
  // node mode keeps `cmd /c` so a relative `node` on PATH resolves; that line
  // begins with `node` (not a quote), so cmd's outer-quote strip never fires.
  const runLine = opts.hostExe
    ? `sh.Run """" & hostExe & """ serve --root """ & root & """${portArg}", 0, False`
    : `sh.Run "cmd /c node """ & hostEntry & """ --root """ & root & """${portArg}", 0, False`;
  // The root as /status prints it, so a stale port file that now belongs to
  // another project's host does not count as ours.
  const statusRoot = `"root":${JSON.stringify(opts.root)}`;

  return [
    'Option Explicit',
    'On Error Resume Next',
    'Dim sh, fso, hostEntry, hostExe, root, statusRoot, port, atStartup, launchError, i',
    'Set sh = CreateObject("WScript.Shell")',
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    `hostEntry = "${vq(opts.hostEntry)}"`,
    `hostExe = "${vq(opts.hostExe ?? '')}"`,
    `root = "${vq(opts.root)}"`,
    `statusRoot = "${vq(statusRoot)}"`,
    'port = ""',
    'launchError = ""',
    'atStartup = False',
    'If WScript.Arguments.Count > 0 Then atStartup = (LCase(WScript.Arguments(0)) = "/startup")',
    '',
    "' Network drives, OneDrive and the like can be ready a while after sign-in",
    'launchError = RootProblem()',
    'If atStartup Then',
    '  For i = 1 To 150',
    '    If launchError = "" Then Exit For',
    '    WScript.Sleep 2000',
    '    launchError = RootProblem()',
    '  Next',
    'End If',
    '',
    'If launchError = "" Then',
    '  Err.Clear',
    `  ${runLine}`,
    `  If Err.Number <> 0 Then launchError = "Could not run the host: " & ${opts.hostExe ? 'hostExe' : 'hostEntry'} & " " & Err.Description`,
    '  Err.Clear',
    'End If',
    '',
    'If launchError = "" Then',
    '  For i = 1 To 20',
    '    WScript.Sleep 500',
    '    port = RunningPort()',
    '    If port <> "" Then Exit For',
    '  Next',
    '  If port = "" Then launchError = "The host did not answer in time."',
    'End If',
    '',
    'WriteLog',
    'If Not atStartup Then',
    '  If launchError = "" Then',
    '    sh.Popup "Stikfix host is running on port " & port & "." & vbCrLf & vbCrLf & "You can start dropping notes.", 5, "Stikfix", 64',
    '  Else',
    '    sh.Popup "The Stikfix host did not start." & vbCrLf & vbCrLf & launchError, 0, "Stikfix", 48',
    '  End If',
    'End If',
    '',
    "' Why the host could not start in this folder yet, or an empty string. A cloud folder",
    "' is there before its files can be read, and the host has to read these two.",
    'Function RootProblem()',
    '  On Error Resume Next',
    '  Dim name, path, f, text',
    '  RootProblem = ""',
    '  If Not fso.FolderExists(root) Then',
    '    RootProblem = "The project folder is not available: " & root',
    '    Exit Function',
    '  End If',
    '  For Each name In Array(".stikfix-port", ".stikfix-token")',
    '    path = fso.BuildPath(root, name)',
    '    If fso.FileExists(path) Then',
    '      Err.Clear',
    '      Set f = fso.OpenTextFile(path, 1)',
    '      If Err.Number = 0 Then',
    '        If Not f.AtEndOfStream Then text = f.ReadAll',
    '        f.Close',
    '      End If',
    '      If Err.Number <> 0 Then',
    '        RootProblem = "Cannot read " & path & ": " & Err.Description & " If the folder is in OneDrive or another cloud drive, check that it is running."',
    '        Err.Clear',
    '        Exit Function',
    '      End If',
    '    End If',
    '  Next',
    'End Function',
    '',
    "' Port of the host answering for this project, or an empty string",
    'Function RunningPort()',
    '  On Error Resume Next',
    '  Dim f, p, http, body',
    '  RunningPort = ""',
    '  p = ""',
    '  Set f = fso.OpenTextFile(fso.BuildPath(root, ".stikfix-port"), 1)',
    '  If Err.Number = 0 Then',
    '    p = Trim(f.ReadAll)',
    '    f.Close',
    '  End If',
    '  Err.Clear',
    '  If Not IsNumeric(p) Then Exit Function',
    '  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")',
    '  http.setTimeouts 500, 500, 1000, 3000',
    '  http.open "GET", "http://127.0.0.1:" & p & "/status", False',
    '  http.send',
    '  body = ""',
    '  body = http.responseText',
    '  If Err.Number <> 0 Then Exit Function',
    '  If InStr(1, body, statusRoot, vbTextCompare) > 0 Then RunningPort = p',
    'End Function',
    '',
    "' Overwrite the log with the outcome of this launch (Unicode, for any path)",
    'Sub WriteLog()',
    '  On Error Resume Next',
    '  Dim log',
    `  Set log = fso.CreateTextFile(fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "${LAUNCH_LOG_FILENAME}"), True, True)`,
    '  If launchError = "" Then',
    '    log.WriteLine Now & " started on port " & port',
    '  Else',
    '    log.WriteLine Now & " FAILED: " & launchError',
    '  End If',
    '  log.Close',
    'End Sub',
    '',
  ].join('\r\n');
}

/**
 * Create a double-click launcher that starts the HTTP host backend,
 * so the user never has to open a terminal.
 *
 * Windows: writes stikfix-host.bat in the stikfix data dir, then creates
 * a Desktop shortcut (.lnk) pointing at that batch file. If the .lnk creation
 * fails, the batch file alone is the acceptable fallback.
 *
 * macOS: writes an executable stikfix-host.command (bash script).
 *
 * Linux: writes stikfix-host.sh + a .desktop entry.
 *
 * Security: the ONLY subprocess allowed is the Windows .lnk creation via
 * execFile(powershell, [argArray]) — mirroring folder-picker.ts safety exactly.
 * No user-controlled values are interpolated into the PowerShell script string;
 * all paths are developer-controlled absolute paths validated before use.
 *
 * Node builtins only (fs, child_process.execFile).
 */
export function createLauncherFiles(opts: LauncherOptions): LauncherResult {
  const plat = opts.plat ?? process.platform;
  const home = opts.home ?? homedir();
  const written: string[] = [];
  const warnings: string[] = [];

  const paths = getLauncherPaths(plat, home);
  const launcherDirPath = launcherDir(plat, home);
  mkdirSync(launcherDirPath, { recursive: true });

  const nodeCmd = 'node';
  const hostEntry = opts.hostEntryPath;
  const rootArg = opts.root;
  const portArg = opts.port !== undefined ? ` --port ${opts.port}` : '';
  // Standalone-exe launcher: run `"<exe>" serve --root ...` instead of
  // `"node" "<hostEntry>" --root ...`. Absent → exact prior node behavior.
  const useExe = typeof opts.hostExe === 'string' && opts.hostExe.length > 0;
  const hostExe = opts.hostExe ?? '';

  if (plat === 'win32') {
    // Write batch file — plain text, no exec required
    const batchLaunch = useExe
      ? `"${hostExe}" serve --root "${rootArg}"${portArg}`
      : `"${nodeCmd}" "${hostEntry}" --root "${rootArg}"${portArg}`;
    const batchContent = [
      '@echo off',
      `rem Stikfix HTTP host launcher — double-click to start the backend`,
      `rem Generated by: npx stikfix init`,
      `rem Root: ${rootArg}`,
      ``,
      batchLaunch,
      `if %ERRORLEVEL% NEQ 0 pause`,
    ].join('\r\n');

    const batchPath = paths.launcher;
    writeFileSync(batchPath, batchContent, { encoding: 'utf8' });
    written.push(batchPath);

    // Hidden launcher. UTF-16LE with a BOM: Windows Script Host reads anything
    // else in the system code page, which breaks paths with e.g. Hebrew letters.
    const vbsPath = join(launcherDir(plat, home), LAUNCHER_VBS_FILENAME);
    const vbs = buildLauncherVbs({ hostEntry, hostExe: opts.hostExe, root: rootArg, port: opts.port });
    writeFileSync(vbsPath, '\uFEFF' + vbs, { encoding: 'utf16le' });
    written.push(vbsPath);

    // Create Desktop shortcut (.lnk) via PowerShell WScript.Shell.
    // The shortcut launches the VBS via wscript.exe so the console stays HIDDEN.
    // Security: ALL paths are developer-controlled absolute strings — no user input.
    // execFile (not exec) — no shell spawned, no injection vector.
    // If this fails for any reason, fall through to the warning (batch file is the fallback).
    // The installer makes its own shortcuts, and only if the user wants one on the desktop.
    if (paths.shortcut && !useExe) {
      // paths.shortcut (from getLauncherPaths) is a HARDCODED GUESS —
      // join(home, 'Desktop', ...) — which is wrong when Windows OneDrive
      // "Known Folder Move" (or a custom Shell-Folder registry override)
      // redirects the Desktop elsewhere. Resolve the REAL current Desktop
      // folder at shortcut-creation time via PowerShell's
      // [Environment]::GetFolderPath('Desktop'), which honors that
      // redirection, and build the .lnk path from that instead. The guess is
      // kept only as the non-fatal fallback message below.
      const guessedLnkPath = paths.shortcut;
      const iconPath = opts.iconPath ?? '';

      // Build PowerShell script as a single string — paths passed as PS variables
      // set from the -Command string. No shell metacharacter interpolation from
      // external data; all values are constants determined at registration time.
      // PowerShell single-quote escaping: replace ' with '' in path strings.
      const safeLnkFileName = LAUNCHER_LNK_FILENAME.replace(/'/g, "''");
      const safeIconPath = iconPath.replace(/'/g, "''");
      const wscriptPath = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'wscript.exe');
      const safeWscript = wscriptPath.replace(/'/g, "''");
      const safeVbsPath = vbsPath.replace(/'/g, "''");

      // $desktop resolves the REAL Desktop (OneDrive KFM / Shell-Folder aware);
      // the script prints the final .lnk path on stdout so Node can capture the
      // ACTUAL path created instead of trusting the hardcoded guess.
      const psScript =
        `$desktop = [Environment]::GetFolderPath('Desktop');` +
        `$lnkPath = Join-Path $desktop '${safeLnkFileName}';` +
        `$ws = New-Object -ComObject WScript.Shell;` +
        `$s = $ws.CreateShortcut($lnkPath);` +
        `$s.TargetPath = '${safeWscript}';` +
        `$s.Arguments = '"${safeVbsPath}"';` +
        `$s.Description = 'Start the Stikfix HTTP backend host';` +
        (safeIconPath ? `$s.IconLocation = '${safeIconPath},0';` : '') +
        `$s.Save();` +
        `Write-Output $lnkPath`;

      // execFileSync — NEVER exec; arg array is static with respect to user input.
      // Synchronous so init reports the shortcut accurately (the async variant
      // raced existsSync in the CLI and printed a false "skipped" message).
      try {
        const stdout = execFileSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', psScript],
          { timeout: 15_000, encoding: 'utf8' },
        );
        // The resolved .lnk path is the last non-empty stdout line. Fall back to
        // the hardcoded guess only if PowerShell somehow printed nothing.
        const resolvedLnkPath =
          stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .pop() ?? guessedLnkPath;
        // Only record the shortcut once it actually exists on disk.
        written.push(resolvedLnkPath);
      } catch (err) {
        // Non-fatal: batch file is the acceptable fallback. The shortcut was not
        // created at guessedLnkPath (or anywhere else), matching prior behavior.
        warnings.push(
          `Desktop shortcut creation failed (non-fatal): ${String((err as Error).message)}. ` +
          `The batch file at ${batchPath} can be used directly.`
        );
      }
    }

  } else if (plat === 'darwin') {
    // macOS: executable .command file (double-click in Finder to run in Terminal)
    const commandContent = [
      '#!/bin/bash',
      `# Stikfix HTTP host launcher — double-click in Finder or drag to Dock`,
      `# Generated by: npx stikfix init`,
      ``,
      ...(useExe
        ? [`exec "${hostExe}" serve --root "${rootArg}"${portArg}`]
        : nodeLaunchLines(`"${hostEntry}" --root "${rootArg}"${portArg}`)),
    ].join('\n');

    const commandPath = paths.launcher;
    writeFileSync(commandPath, commandContent, { encoding: 'utf8', mode: 0o755 });
    written.push(commandPath);

  } else {
    // Linux: executable shell script + .desktop entry
    const shContent = [
      '#!/bin/sh',
      `# Stikfix HTTP host launcher`,
      `# Generated by: npx stikfix init`,
      ``,
      ...(useExe
        ? [`exec "${hostExe}" serve --root "${rootArg}"${portArg}`]
        : nodeLaunchLines(`"${hostEntry}" --root "${rootArg}"${portArg}`)),
    ].join('\n');

    const shPath = paths.launcher;
    writeFileSync(shPath, shContent, { encoding: 'utf8' });
    try {
      chmodSync(shPath, 0o755);
    } catch {
      warnings.push(`Could not chmod 755 ${shPath} — run: chmod +x "${shPath}"`);
    }
    written.push(shPath);

    // .desktop entry
    if (paths.desktopEntry) {
      const desktopDir = dirname(paths.desktopEntry);
      mkdirSync(desktopDir, { recursive: true });
      const iconLine = opts.iconPath ? `Icon=${opts.iconPath}` : 'Icon=utilities-terminal';
      const desktopContent = [
        '[Desktop Entry]',
        'Version=1.0',
        'Type=Application',
        'Name=Stikfix Host',
        'Comment=Start the Stikfix HTTP backend host',
        `Exec=${shPath}`,
        iconLine,
        'Terminal=true',
        'Categories=Development;',
      ].join('\n');

      writeFileSync(paths.desktopEntry, desktopContent, { encoding: 'utf8', mode: 0o644 });
      written.push(paths.desktopEntry);
    }
  }

  return { written, warnings };
}

// ---------------------------------------------------------------------------
// registerStartup / unregisterStartup — HKCU Run entry (Windows startup autoload)
// ---------------------------------------------------------------------------

// HKCU Run key + value name for the "start host on Windows login" feature.
// HKCU (Pitfall 5 — never HKLM); the value data launches the existing hidden
// VBS launcher via wscript.exe so no console window ever appears.
const REG_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const REG_RUN_VALUE = 'stikfix-host';

interface StartupOptions {
  plat?: NodeJS.Platform;
  home?: string;
  /**
   * Injectable registry writer (win32). Defaults to the real `reg ADD`.
   * Tests MUST pass a no-op: the Run value name is a hardcoded HKCU constant,
   * so a real `reg ADD` from a test would register a phantom login item pointing
   * at a temp VBS deleted in afterEach.
   */
  execReg?: (args: readonly string[]) => void;
}

/**
 * Register the stikfix host to start automatically on Windows login by adding
 * an HKCU Run entry that launches the existing hidden VBS launcher (created by
 * createLauncherFiles) via wscript.exe — so no console window is shown.
 *
 * Value data: `wscript.exe //B //Nologo "<abs vbsPath>" /startup` — reuses the same VBS path that
 * createLauncherFiles/getLauncherPaths compute (LAUNCHER_VBS_FILENAME in the
 * stikfix data dir).
 *
 * Non-win32: no-op (startup autoload is Windows-only for now).
 * execFileSync is used (NEVER exec, NEVER shell) — mirrors registerNativeHost.
 */
export function registerStartup(opts: StartupOptions = {}): void {
  const plat = opts.plat ?? process.platform;
  if (plat !== 'win32') {
    // Startup autoload is Windows-only for now — no-op on other platforms.
    return;
  }
  const home = opts.home ?? homedir();
  const vbsPath = join(launcherDir(plat, home), LAUNCHER_VBS_FILENAME);
  const wscriptPath = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'wscript.exe');
  // //B suppresses script-error dialogs; /startup keeps the script itself quiet.
  const runData = `"${wscriptPath}" //B //Nologo "${vbsPath}" /startup`;

  const execReg = opts.execReg ?? ((args: readonly string[]) => {
    execFileSync('reg', args as string[]);
  });
  // /f overwrites any existing value without prompting (idempotent re-register).
  execReg(['ADD', REG_RUN_KEY, '/v', REG_RUN_VALUE, '/t', 'REG_SZ', '/d', runData, '/f']);
}

/** Bring an existing Run entry up to date; returns whether there is one. Non-win32: false. */
export function refreshStartup(opts: StartupOptions = {}): boolean {
  if ((opts.plat ?? process.platform) !== 'win32') return false;
  const execReg = opts.execReg ?? ((args: readonly string[]) => {
    execFileSync('reg', args as string[], { stdio: 'ignore' });
  });
  try {
    execReg(['QUERY', REG_RUN_KEY, '/v', REG_RUN_VALUE]);
  } catch {
    return false; // reg.exe fails when the value does not exist
  }
  registerStartup(opts);
  return true;
}

/**
 * Remove the HKCU Run entry created by registerStartup. Idempotent: does not
 * throw if the value is already absent (reg DELETE /f tolerates a missing value;
 * a non-zero exit is swallowed). Non-win32: no-op.
 */
export function unregisterStartup(opts: StartupOptions = {}): void {
  const plat = opts.plat ?? process.platform;
  if (plat !== 'win32') {
    return;
  }
  const execReg = opts.execReg ?? ((args: readonly string[]) => {
    // stdio:'ignore' so reg.exe's benign "unable to find the specified registry
    // key or value" message on an already-absent value never leaks to the
    // console — removal is idempotent, so that case is expected, not an error.
    execFileSync('reg', args as string[], { stdio: 'ignore' });
  });
  // /f suppresses the confirmation prompt and tolerates an absent value.
  try {
    execReg(['DELETE', REG_RUN_KEY, '/v', REG_RUN_VALUE, '/f']);
  } catch {
    // Value may not exist — ignore (idempotent removal).
  }
}

// ---------------------------------------------------------------------------
// registerNativeHost — write manifest + optional registry keys
// ---------------------------------------------------------------------------

interface RegisterOptions {
  extensionId: string;
  hostBinPath: string;
  plat?: NodeJS.Platform;
  home?: string;
  /**
   * Target browser family. 'chrome' (default) registers Chrome + Edge HKCU keys
   * and emits `allowed_origins`; 'firefox' registers the Mozilla HKCU key and
   * emits `allowed_extensions`. Default preserves existing caller behavior.
   */
  browser?: TargetBrowser;
  /**
   * Injectable registry writer (win32). Defaults to the real `reg ADD`.
   * Tests MUST pass a no-op here: the registry key name is a hardcoded HKCU
   * constant, so a real `reg ADD` from a test pollutes the developer's actual
   * Chrome/Edge/Firefox registration (and points it at a temp manifest that is
   * deleted in afterEach — breaking native messaging until `init` is re-run).
   */
  execReg?: (args: readonly string[]) => void;
  /**
   * When true, point the native-messaging manifest `path` DIRECTLY at
   * `hostBinPath` (the standalone stikfix-host.exe, which self-detects native
   * mode) and SKIP writing the node/.cjs launcher wrapper. Default false
   * preserves the existing npx/node behavior exactly (manifest points at a
   * per-OS wrapper that runs `node <abs cjs>`).
   */
  directPath?: boolean;
}

/**
 * Write the native-messaging manifest and, on Windows, register the matching
 * HKCU registry key(s):
 *   - chrome  → Google\Chrome + Microsoft\Edge keys, `allowed_origins`
 *   - firefox → Mozilla key, `allowed_extensions`
 *
 * execFileSync is used (NEVER exec, NEVER shell) — T-09-03.
 */
export function registerNativeHost(opts: RegisterOptions): void {
  const plat = opts.plat ?? process.platform;
  const home = opts.home ?? homedir();
  const browser = opts.browser ?? 'chrome';

  const manifestPath = nativeManifestPath(plat, home, browser);
  // Default (npx/node install): Chrome's CreateProcess (and Firefox on Windows)
  // cannot run a .cjs directly — point the manifest at a per-OS wrapper that
  // runs `node <abs cjs>`. Standalone-exe install (directPath): the exe self-
  // detects native mode, so point the manifest straight at it — no wrapper.
  const manifestTarget = opts.directPath
    ? resolve(opts.hostBinPath)
    : writeNativeWrapper(opts.hostBinPath, plat, home, browser);
  const manifest = buildManifest(opts.extensionId, manifestTarget, browser);
  writeManifest(manifest, manifestPath);

  // Only where Edge is in use: its folder must not appear for someone without Edge.
  const edgePath = browser === 'chrome' ? edgeManifestPath(plat, home) : null;
  if (edgePath && existsSync(dirname(dirname(edgePath)))) writeManifest(manifest, edgePath);

  if (plat === 'win32') {
    const execReg = opts.execReg ?? ((args: readonly string[]) => {
      execFileSync('reg', args as string[]);
    });
    if (browser === 'firefox') {
      // Register for Firefox (HKCU — Pitfall 5, never HKLM)
      execReg(['ADD', REG_FIREFOX_KEY, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
    } else {
      // Register for Chrome (HKCU — Pitfall 5, never HKLM)
      execReg(['ADD', REG_CHROME_KEY, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
      // Register for Edge (drop-in, D-05)
      execReg(['ADD', REG_EDGE_KEY, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
    }
  }
}

// ---------------------------------------------------------------------------
// unregisterNativeHost — remove manifest + optional registry keys + launchers
// ---------------------------------------------------------------------------

interface UnregisterOptions {
  plat?: NodeJS.Platform;
  home?: string;
  /**
   * Target browser family. 'chrome' (default) removes the Chrome + Edge keys;
   * 'firefox' removes the Mozilla key and uses the Firefox manifest/wrapper paths.
   */
  browser?: TargetBrowser;
  /** Override the manifest path (used by tests to avoid touching real OS paths) */
  manifestPath?: string;
  /** Override launcher paths (used by tests) */
  launcherPaths?: Partial<LauncherPaths>;
}

/**
 * Remove the native-messaging manifest, launcher files, Desktop shortcut,
 * and on Windows delete the matching HKCU registry key(s):
 *   - chrome  → Google\Chrome + Microsoft\Edge keys
 *   - firefox → Mozilla key
 *
 * Idempotent: does not throw if any artifact is already absent.
 * execFileSync is used (NEVER exec) with the /f flag to tolerate absent keys.
 */
export function unregisterNativeHost(opts: UnregisterOptions = {}): void {
  const plat = opts.plat ?? process.platform;
  const home = opts.home ?? homedir();
  const browser = opts.browser ?? 'chrome';
  const manifestPath = opts.manifestPath ?? nativeManifestPath(plat, home, browser);

  rmSync(manifestPath, { force: true });
  const edgePath = browser === 'chrome' ? edgeManifestPath(plat, home) : null;
  if (edgePath) rmSync(edgePath, { force: true });
  rmSync(nativeWrapperPath(plat, home, browser), { force: true });

  // Remove launcher files
  const defaultPaths = getLauncherPaths(plat, home);
  const lPaths: LauncherPaths = {
    launcher: opts.launcherPaths?.launcher ?? defaultPaths.launcher,
    shortcut: opts.launcherPaths?.shortcut !== undefined
      ? opts.launcherPaths.shortcut
      : defaultPaths.shortcut,
    desktopEntry: opts.launcherPaths?.desktopEntry !== undefined
      ? opts.launcherPaths.desktopEntry
      : defaultPaths.desktopEntry,
  };

  rmSync(lPaths.launcher, { force: true });
  if (lPaths.shortcut) rmSync(lPaths.shortcut, { force: true });
  if (lPaths.desktopEntry) rmSync(lPaths.desktopEntry, { force: true });

  // Remove the hidden-launch VBS (win32 only — written by createLauncherFiles)
  if (plat === 'win32') {
    rmSync(join(launcherDir(plat, home), LAUNCHER_VBS_FILENAME), { force: true });
    rmSync(join(launcherDir(plat, home), LAUNCH_LOG_FILENAME), { force: true });
    rmSync(trayScriptPath(home), { force: true });
  }

  if (plat === 'win32') {
    // /f flag suppresses "are you sure?" prompt; tolerates absent key (non-zero exit ignored)
    if (browser === 'firefox') {
      try {
        execFileSync('reg', ['DELETE', REG_FIREFOX_KEY, '/f']);
      } catch {
        // Key may not exist — ignore
      }
    } else {
      try {
        execFileSync('reg', ['DELETE', REG_CHROME_KEY, '/f']);
      } catch {
        // Key may not exist — ignore
      }
      try {
        execFileSync('reg', ['DELETE', REG_EDGE_KEY, '/f']);
      } catch {
        // Key may not exist — ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// enumerateArtifacts — complete list of paths/keys created by init (ONB-05)
// ---------------------------------------------------------------------------

interface ArtifactOptions {
  plat?: NodeJS.Platform;
  home?: string;
  root?: string;
  /**
   * Target browser family. 'chrome' (default) enumerates Chrome + Edge
   * artifacts; 'firefox' enumerates the Mozilla manifest path + registry key.
   */
  browser?: TargetBrowser;
}

interface ArtifactList {
  paths: string[];
  registryKeys: string[];
}

/**
 * Return the complete list of filesystem paths and registry keys that
 * `registerNativeHost` + `createLauncherFiles` create, so `uninstall` can
 * remove everything and leave no orphaned artifacts (ONB-05 / T-09-05).
 *
 * paths includes:
 *   - native-messaging manifest JSON
 *   - stikfix config file (~/.config/stikfix/config.json)
 *   - <root>/.stikfix-port (written by HTTP host on startup)
 *   - launcher batch/command/sh file
 *   - Desktop shortcut (.lnk on win32) or .desktop entry (linux)
 *
 * registryKeys (win32 only):
 *   - HKCU Chrome NativeMessagingHosts key
 *   - HKCU Edge NativeMessagingHosts key
 */
export function enumerateArtifacts(opts: ArtifactOptions = {}): ArtifactList {
  const plat = opts.plat ?? process.platform;
  const home = opts.home ?? homedir();
  const root = opts.root;
  const browser = opts.browser ?? 'chrome';

  const paths: string[] = [
    nativeManifestPath(plat, home, browser),
    nativeWrapperPath(plat, home, browser),
    CONFIG_PATH(home),
  ];
  const edgePath = browser === 'chrome' ? edgeManifestPath(plat, home) : null;
  if (edgePath) paths.push(edgePath);

  // .stikfix-port is written by the HTTP host alongside .stikfix-token
  if (root) {
    paths.push(join(root, '.stikfix-port'));
  } else {
    // Include a generic indicator when root is unknown
    paths.push('.stikfix-port');
  }

  // Launcher files created by createLauncherFiles
  const lPaths = getLauncherPaths(plat, home);
  paths.push(lPaths.launcher);
  if (lPaths.shortcut) paths.push(lPaths.shortcut);
  if (lPaths.desktopEntry) paths.push(lPaths.desktopEntry);
  if (plat === 'win32') {
    paths.push(join(launcherDir(plat, home), LAUNCHER_VBS_FILENAME));
    paths.push(join(launcherDir(plat, home), LAUNCH_LOG_FILENAME));
    paths.push(trayScriptPath(home));
  }

  const registryKeys: string[] =
    plat === 'win32'
      ? browser === 'firefox'
        ? [REG_FIREFOX_KEY]
        : [REG_CHROME_KEY, REG_EDGE_KEY]
      : [];

  return { paths, registryKeys };
}

// ---------------------------------------------------------------------------
// teardownHost — shared uninstall sequence (native host + startup + config)
// ---------------------------------------------------------------------------

export interface TeardownOptions {
  plat?: NodeJS.Platform;
  home?: string;
  browser?: TargetBrowser;
}

export interface TeardownResult {
  /** False only if unregisterNativeHost threw unexpectedly (it is idempotent internally). */
  manifestRemoved: boolean;
  manifestError?: string;
  /** Set only if unregisterStartup threw unexpectedly (it is idempotent internally). */
  startupError?: string;
  configPath: string;
  configRemoved: boolean;
}

/**
 * Shared uninstall teardown used by BOTH `bin/stikfix.ts uninstall` and the
 * standalone exe's `stikfix-host uninstall` subcommand, so the two entry
 * points stay behaviorally equivalent and neither duplicates the removal
 * logic inline:
 *   - remove the native-messaging manifest + HKCU registry keys, launcher
 *     files, and Desktop shortcut (via unregisterNativeHost)
 *   - remove the Windows startup (HKCU Run) autoload entry (via unregisterStartup)
 *   - remove the stikfix config.json
 *   - remove stikfix's own folders, if nothing else is in them
 *
 * Idempotent: every step tolerates an already-absent file/key — matches the
 * existing idempotent contracts of unregisterNativeHost/unregisterStartup.
 * No console output here — callers own their own user-facing messages/format
 * (bin/stikfix.ts prints plain text lines; the exe prints JSON).
 */
export function teardownHost(opts: TeardownOptions = {}): TeardownResult {
  const plat = opts.plat ?? process.platform;
  const home = opts.home ?? homedir();
  const browser = opts.browser ?? 'chrome';

  const result: TeardownResult = {
    manifestRemoved: true,
    configPath: CONFIG_PATH(home),
    configRemoved: false,
  };

  try {
    unregisterNativeHost({ plat, home, browser });
  } catch (err) {
    result.manifestRemoved = false;
    result.manifestError = err instanceof Error ? err.message : String(err);
  }

  try {
    unregisterStartup({ plat, home });
  } catch (err) {
    result.startupError = err instanceof Error ? err.message : String(err);
  }

  try {
    rmSync(result.configPath, { force: true });
    result.configRemoved = true;
  } catch {
    result.configRemoved = false;
  }

  for (const dir of [launcherDir(plat, home), dirname(result.configPath)]) {
    try {
      rmdirSync(dir); // fails when a file is left in it, and then the folder stays
    } catch {
      /* already gone, or not empty */
    }
  }

  return result;
}

// Re-export isInsideDir for consumers that need path validation
export { isInsideDir };
