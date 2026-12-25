#!/usr/bin/env node
/**
 * stikfix bootstrapper CLI — npx stikfix init / uninstall
 *
 * ONB-01: One-command, cross-platform setup for the native host.
 *
 * Compiled to dist/host/bin/stikfix.js by tsconfig.host.json, then
 * bundled to dist/host/stikfix-init.cjs by esbuild (npm run build:host-bin).
 *
 * Node builtins only — no WXT, no Chrome imports.
 */

import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join, basename, dirname } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

import { registerNativeHost, createLauncherFiles, refreshStartup, registerStartup, unregisterStartup, teardownHost, DEFAULT_GECKO_ID } from '../host/src/bootstrap/register.js';
import type { TargetBrowser } from '../host/src/bootstrap/register.js';
import { createRoot, defaultRoot, savedRoot, VERSION } from '../host/src/config.js';
import { STABLE_EXTENSION_ID, MANIFEST_PUBLIC_KEY } from '../host/src/extension-id.js';
import { installExtension, removeExtension } from './extension-install.js';
import { hostDir, installHost, removeHost } from './host-install.js';
import { describeRestart, otherRoots, restartHost, stopCommands } from './host-restart.js';
import { installReviewNotesSkill, removeReviewNotesSkill } from './skill-install.js';
// esbuild inlines this file's text via `--loader:.md=text` (build:host-bin);
// tsc sees it as `string` through the ambient `*.md` module decl (bin/md-text.d.ts).
import SKILL_MD from '../skill/SKILL.md';

// ---------------------------------------------------------------------------
// CLI parsing — positionals for subcommand dispatch
// ---------------------------------------------------------------------------

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: 'string' },
    'extension-id': { type: 'string' },
    port: { type: 'string' },
    browser: { type: 'string' },
    startup: { type: 'boolean' },
    'no-startup': { type: 'boolean' },
    'no-skill': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
  strict: false,
});

const [subcommand] = positionals;

// ---------------------------------------------------------------------------
// Browser resolution (shared by init + uninstall)
// ---------------------------------------------------------------------------

/**
 * Resolve the --browser flag to a TargetBrowser, exiting with an error on any
 * value other than chrome/firefox. Default (flag absent) is chrome — which
 * covers Chrome + Edge. Used by both init and uninstall so an unknown value is
 * never silently coerced to chrome.
 */
function resolveBrowser(raw: unknown): TargetBrowser {
  if (raw === undefined) return 'chrome';
  if (typeof raw !== 'string' || !['chrome', 'firefox'].includes(raw.toLowerCase())) {
    console.error(`stikfix: unknown --browser "${String(raw)}" (expected chrome or firefox)`);
    process.exit(1);
  }
  return raw.toLowerCase() === 'firefox' ? 'firefox' : 'chrome';
}

// ---------------------------------------------------------------------------
// Startup (Windows login autoload) — flag resolution + interactive prompt
// ---------------------------------------------------------------------------

/**
 * Read a single line SYNCHRONOUSLY from stdin (fd 0). Needed because the init
 * flow is top-level synchronous code compiled to a CJS bundle (esbuild
 * --format=cjs), which cannot use top-level await — so readline's async
 * `question` is unavailable here. Returns the trimmed line (without newline),
 * or '' on EOF/read error.
 */
function promptLineSync(): string {
  // Import lazily so a non-interactive path never touches fs for this.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { readSync } = require('node:fs') as typeof import('node:fs');
  const buf = Buffer.alloc(1);
  let line = '';
  for (;;) {
    let bytes = 0;
    try {
      bytes = readSync(0, buf, 0, 1, null);
    } catch {
      // EAGAIN or closed stdin — stop reading.
      break;
    }
    if (bytes === 0) break; // EOF
    const ch = buf.toString('utf8', 0, 1);
    if (ch === '\n') break;
    if (ch === '\r') continue;
    line += ch;
  }
  return line.trim();
}

/**
 * Decide whether to register Windows startup autoload, honoring flags first,
 * then an interactive prompt (DEFAULT ON). Without either, nobody was asked. Only meaningful
 * on win32; callers already gate on platform for the actual registration.
 *
 * Returns true = register, false = remove, undefined = leave as it is.
 */
function resolveStartupChoice(
  forceOn: boolean,
  forceOff: boolean,
  isTTY: boolean,
): boolean | undefined {
  if (forceOn) return true;
  if (forceOff) return false;
  if (isTTY) {
    process.stdout.write('Start stikfix host automatically on Windows login? [Y/n] ');
    const answer = promptLineSync().toLowerCase();
    // Empty / y / yes = yes (DEFAULT ON); n / no = no.
    if (answer === 'n' || answer === 'no') return false;
    return true;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Config path
// ---------------------------------------------------------------------------

const CONFIG_DIR = join(homedir(), '.config', 'stikfix');
const CONFIG_PATH = join(CONFIG_DIR, 'config.json');

// ---------------------------------------------------------------------------
// init subcommand
// ---------------------------------------------------------------------------

async function init(): Promise<void> {
  const rawRoot = values['root'];
  const rawExtId = values['extension-id'];
  const rawPort = values['port'];
  const rawBrowser = values['browser'];

  // --root is optional: stikfix is set up once per user, and every site gets its own
  // folder on its first note. Without it, keep the folder of the last setup, so that
  // updating from any directory changes nothing.
  const givenRoot = typeof rawRoot === 'string' && rawRoot !== '' ? rawRoot : undefined;
  const rootArg = givenRoot ?? savedRoot(CONFIG_PATH) ?? defaultRoot(process.platform, homedir());

  // Resolve target browser (default chrome — covers Chrome + Edge).
  const browser: TargetBrowser = resolveBrowser(rawBrowser);
  const isFirefox = browser === 'firefox';

  // Resolve the extension identity.
  //  - chrome:  default to the stable derived extension ID (pinned by the
  //             manifest `key` in wxt.config.ts). Override via --extension-id
  //             after a CWS publish that uses a different key.
  //  - firefox: default to the gecko add-on id (matches
  //             browser_specific_settings.gecko.id). --extension-id may pass a
  //             custom gecko id string.
  const extensionId: string =
    rawExtId && typeof rawExtId === 'string'
      ? rawExtId
      : isFirefox
        ? DEFAULT_GECKO_ID
        : STABLE_EXTENSION_ID;

  const port: number | undefined = rawPort ? parseInt(rawPort as string, 10) : undefined;

  const root = resolve(rootArg);
  const name = basename(root);
  const notesDir = join(root, 'notes');
  if (givenRoot === undefined) {
    const problem = createRoot(root);
    if (problem) {
      console.error('stikfix init: ' + problem);
      process.exit(1);
    }
  }

  // __dirname is dist/host/ of the package or the checkout.
  const projectRoot = resolve(join(__dirname, '..', '..'));
  // A source checkout runs its own build output, so that a rebuild is picked up.
  const fromSource = existsSync(join(projectRoot, 'wxt.config.ts'));

  // .lnk shortcuts need an .ico (a .png renders unreliably); .desktop files take the PNG.
  let iconPath: string | undefined = join(
    projectRoot, 'public', 'icon', process.platform === 'win32' ? 'stikfix.ico' : '128.png',
  );
  if (!existsSync(iconPath)) iconPath = undefined;

  let hostEntryPath = fromSource ? join(__dirname, 'src', 'index.js') : join(__dirname, 'stikfix-host.cjs');
  let hostBinPath = join(__dirname, 'stikfix-native.cjs');
  if (!fromSource) {
    try {
      [hostEntryPath, hostBinPath, iconPath] = installHost(
        homedir(),
        [hostEntryPath, hostBinPath, ...(iconPath ? [iconPath] : [])],
      );
    } catch (err) {
      console.error('stikfix init: could not copy the host to ' + hostDir(homedir()) + ': ' + String(err));
      process.exit(1);
    }
  }

  // Write config file — read by native host at startup.
  // hostEntry + nodePath let the native START_HOST handler spawn a detached
  // HTTP host without re-deriving these paths (nodePath = the Node that ran init).
  mkdirSync(CONFIG_DIR, { recursive: true });
  const config = { root, name, notesDir, hostEntry: hostEntryPath, nodePath: process.execPath };
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });

  try {
    registerNativeHost({ extensionId, hostBinPath, browser });
  } catch (err) {
    console.error('stikfix init: failed to register native host:', String(err));
    process.exit(1);
  }

  // Resolve the WXT output directory for the target browser. WXT can emit
  // firefox as MV2 or MV3 depending on config, so probe both names and fall back
  // to the first that exists (else firefox-mv3 for the load instructions).
  const firefoxOutputCandidates = [
    join(projectRoot, '.output', 'firefox-mv2'),
    join(projectRoot, '.output', 'firefox-mv3'),
  ];
  const chromeOutputDir = join(projectRoot, '.output', 'chrome-mv3');
  const browserOutputDir = isFirefox
    ? (firefoxOutputCandidates.find((d) => existsSync(d)) ?? firefoxOutputCandidates[1])
    : chromeOutputDir;

  const launcherResult = createLauncherFiles({
    hostEntryPath,
    root,
    port,
    iconPath,
  });

  // Surface any non-fatal launcher warnings
  for (const warn of launcherResult.warnings) {
    console.warn('  [warn] ' + warn);
  }

  // ---------------------------------------------------------------------------
  // Windows startup autoload (default ON) — register an HKCU Run entry that
  // launches the hidden VBS launcher (just written by createLauncherFiles) on
  // login. Flags: --startup (force on) / --no-startup (force off) skip the
  // prompt. Interactive TTY prompts (default ON); non-TTY with no flag keeps
  // what is there.
  // Windows-only for now.
  // ---------------------------------------------------------------------------

  if (process.platform === 'win32') {
    const wantStartup = resolveStartupChoice(
      values['startup'] === true,
      values['no-startup'] === true,
      Boolean(process.stdin.isTTY),
    );
    if (wantStartup !== false) {
      try {
        if (wantStartup) registerStartup();
        const enabled = wantStartup || refreshStartup();
        console.log(
          enabled
            ? '  Startup:      enabled — the host will start on Windows login.'
            : '  Startup:      not enabled (enable with: npx --yes stikfix@latest init --startup).',
        );
      } catch (err) {
        console.warn(
          '  [warn] Could not register Windows startup autoload (non-fatal): ' + String(err),
        );
      }
    } else {
      // Ensure any prior autoload entry is cleared if the user opted out.
      try {
        unregisterStartup();
      } catch {
        // Idempotent — ignore.
      }
      console.log('  Startup:      not enabled.');
    }
  } else if (values['startup'] === true) {
    // Honor the explicit flag with a clear note that it is Windows-only for now.
    console.log('  Startup:      skipped — startup autoload is Windows-only for now.');
  }

  const extension =
    isFirefox || fromSource
      ? { ok: true as const, path: resolve(browserOutputDir) }
      : installExtension(homedir(), chromeOutputDir);

  // After the extension: it looks for its own update as soon as it sees a newer host.
  const launcher =
    process.platform === 'win32'
      ? launcherResult.written.find((p) => p.endsWith('.bat')) ?? ''
      : launcherResult.written[0] ?? '';
  const restart = await restartHost({ root, version: VERSION, hostEntry: hostEntryPath, nodePath: process.execPath, port });
  const hostLines = describeRestart(restart, VERSION, `"${launcher}"`);
  const otherLines: string[] = [];
  for (const other of await otherRoots(root)) {
    const result = await restartHost({ root: other, version: VERSION, hostEntry: hostEntryPath, nodePath: process.execPath });
    const start = `"${process.execPath}" "${hostEntryPath}" --root "${other}"` +
      ('fixedPort' in result && result.fixedPort !== undefined ? ` --port ${result.fixedPort}` : '');
    if (result.kind !== 'current') otherLines.push(...(describeRestart(result, VERSION, start) ?? []).map((line, i) => (i ? line : `${other}: ${line}`)));
  }

  // ---------------------------------------------------------------------------
  // Success output
  // ---------------------------------------------------------------------------

  console.log('');
  console.log('stikfix ' + VERSION + ' is installed.');
  console.log('');
  console.log('  Default folder: ' + root + (givenRoot === undefined ? '  (choose another with --root <dir>)' : ''));
  console.log('                  Each site asks for its own project folder with the first note.');
  console.log('');

  if (rawExtId !== undefined) {
    console.log('  Extension ID:   ' + extensionId + '  (from --extension-id)');
    console.log('');
  }
  console.log('--- Next steps ---');
  console.log('');
  if (hostLines) {
    const [first, ...more] = hostLines;
    console.log('  1. ' + first);
    for (const line of more) console.log('     ' + line);
  } else {
    console.log('  1. Start the host, the small program that saves your notes:');
  }

  if (otherLines.length > 0) {
    console.log('     Hosts of other projects:');
    for (const line of otherLines) console.log('       ' + line);
  }

  if (hostLines) {
    // Nothing to start, or the lines above say how.
  } else if (process.platform === 'win32') {
    // createLauncherFiles resolves the REAL Desktop folder (OneDrive Known
    // Folder Move aware) at shortcut-creation time and reports the ACTUAL
    // .lnk path it wrote in `written` — never assume join(home, 'Desktop', ...).
    const lnkPath = launcherResult.written.find((p) => p.endsWith('.lnk')) ?? '';
    const batchPath = launcherResult.written.find((p) => p.endsWith('.bat')) ?? '';
    if (lnkPath && existsSync(lnkPath)) {
      console.log('       Desktop shortcut: "Stikfix Host" (icon on your Desktop)');
    } else if (batchPath) {
      console.log('       Batch file: ' + batchPath);
      console.log('       (Desktop shortcut creation is in progress or was skipped — use the batch file above)');
    }
  } else if (process.platform === 'darwin') {
    const commandPath = launcherResult.written[0] ?? '';
    console.log('       open "' + commandPath + '"');
    console.log('       It opens a window. Keep it open while you use stikfix.');
  } else {
    const shPath = launcherResult.written.find((p) => p.endsWith('.sh')) ?? '';
    console.log('       Open "Stikfix Host" in your applications menu, or run: "' + shPath + '"');
    console.log('       It opens a window. Keep it open while you use stikfix.');
  }

  console.log('');
  if (!extension.ok) {
    console.error('  [warn] The extension was not copied to ' + extension.path + ': ' + extension.error);
  } else if (!existsSync(join(extension.path, 'manifest.json'))) {
    console.log('  2. Build the extension from source, then load it:');
    console.log('       https://github.com/omernesh/stikfix#development');
  } else if (isFirefox) {
    console.log('  2. Load the extension (temporary add-on):');
    console.log('       about:debugging#/runtime/this-firefox  →  Load Temporary Add-on…');
    console.log('       Pick: ' + join(extension.path, 'manifest.json'));
  } else {
    console.log('  2. Load the extension:');
    console.log('       chrome://extensions  →  Developer mode ON  →  Load unpacked');
    console.log('       Folder: ' + extension.path);
    console.log('       Already loaded from there? It updates itself.');
  }
  console.log('');
  console.log('  3. Open your app, click the stikfix icon and "Enter Review Mode".');
  console.log('     Pairing happens by itself. If it did not, the popup says what to do.');
  console.log('');

  // Install the review-notes skill for Claude Code (user-level, all projects),
  // unless the user opted out with --no-skill. Best-effort: a failure here never
  // fails init (the native host is already registered) — just surfaces a warning.
  if (values['no-skill'] === true) {
    console.log('  Skill:        skipped — review-notes skill not installed (--no-skill).');
  } else {
    const skillResult = installReviewNotesSkill(homedir(), SKILL_MD);
    if (skillResult.ok) {
      console.log('  ✓ Installed the review-notes skill for Claude Code → ' + skillResult.path);
    } else {
      console.error('stikfix init: could not install review-notes skill: ' + skillResult.error + ' (copy skill/SKILL.md manually)');
    }
  }
  console.log('');

  console.log('To keep the host up-to-date:');
  console.log('  npx --yes stikfix@latest init');
  console.log('  It also replaces the hosts that are still running.');

}

// ---------------------------------------------------------------------------
// uninstall subcommand
// ---------------------------------------------------------------------------

const wantsHelp = values.help === true || subcommand === 'help';

if (subcommand === 'init' && !wantsHelp) {
  void init();
} else if (subcommand === 'uninstall' && !wantsHelp) {
  const browser: TargetBrowser = resolveBrowser(values['browser']);

  try {
    removeHost(homedir());
  } catch (err) {
    console.error('stikfix uninstall: could not remove ' + hostDir(homedir()) + ':', String(err));
  }

  // Shared teardown (also used by the standalone exe's `uninstall` subcommand)
  // — removes the native-host manifest/registry keys/launchers, the startup
  // autoload entry, and config.json. Each step is idempotent internally.
  const teardown = teardownHost({ browser });

  if (teardown.manifestError) {
    console.error('stikfix uninstall: error removing native-host manifest:', teardown.manifestError);
    // Continue to remove config file even if manifest removal failed
  }

  if (teardown.startupError) {
    console.error('stikfix uninstall: error removing startup entry:', teardown.startupError);
    // Non-fatal — continue.
  }

  // Best-effort removal of the user-level review-notes skill (never fails uninstall).
  const skillRemoval = removeReviewNotesSkill(homedir());

  const extensionRemoval = removeExtension(homedir());

  console.log('stikfix is removed from this computer. Your notes stay where they are.');
  console.log('  host, launcher, autostart and settings removed');
  console.log(
    skillRemoval.removed
      ? '  review-notes skill removed'
      : '  review-notes skill not present (nothing to remove)',
  );
  if (extensionRemoval.removed) {
    console.log('  extension folder removed');
  }
  console.log('');
  console.log('Still to do: remove stikfix on the extensions page of your browser.');
  void stopCommands().then((commands) => {
    if (commands.length === 0) return;
    console.log('A host is still running. Stop it with:');
    for (const command of commands) console.log('  ' + command);
  });

// ---------------------------------------------------------------------------
// unknown subcommand
// ---------------------------------------------------------------------------

} else {
  (wantsHelp ? console.log : console.error)(`Usage: npx --yes stikfix@latest <init|uninstall> [options]

  init        Install or update stikfix. Run it once per computer, from any folder
  uninstall   Remove stikfix. Your notes stay

Options for init:
  --root <dir>              Default folder for notes (default: stikfix-notes in your home folder,
                            on Windows in Documents)
  --port <port>             Port of the host (default: the first free one from 39240)
  --startup, --no-startup   Windows: start the host when you sign in, or not
  --no-skill                Do not install the review-notes skill for Claude Code
  --extension-id <id>       ID of an extension you built yourself

Option for both:
  --browser <name>          chrome (also covers Edge; default) or firefox`);
  process.exit(wantsHelp ? 0 : 1);
}
