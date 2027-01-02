/**
 * What all browsers on this computer share: which folder a site's notes go to, and the
 * "Sync notes to git" and "Fetch teammates' notes" switches of each folder.
 *
 * Reached over native messaging only, which web pages and other extensions cannot use.
 * The HTTP server must never read or write it: these settings decide where files are
 * written and what is pushed.
 */

import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { replaceFile } from './safe-write.js';
import { validateChosenFolder } from './validate-folder.js';

export interface SharedSettings {
  /** site origin → project folder */
  origins: Record<string, string>;
  /** folder → on, keyed as the extension compares folders */
  gitSync: Record<string, boolean>;
  fetchNotes: Record<string, boolean>;
}

export interface SettingsRequest {
  /** What a browser already had, sent once, when it first shares. */
  join?: unknown;
  /** Switches the user has just changed in a browser. */
  set?: unknown;
}

export const sharedSettingsPath = (home: string = homedir()): string =>
  join(home, '.config', 'stikfix', 'shared-settings.json');

const isOrigin = (key: string) => key === 'null' || /^https?:\/\//.test(key);

function entries(value: unknown, key: string): [string, unknown][] {
  const map = (value as Record<string, unknown> | undefined)?.[key];
  return typeof map === 'object' && map !== null ? Object.entries(map) : [];
}

const switches = (value: unknown, key: string) =>
  entries(value, key).filter((e): e is [string, boolean] => isAbsolute(e[0]) && typeof e[1] === 'boolean');

const origins = (value: unknown) =>
  entries(value, 'origins').filter((e): e is [string, string] => isOrigin(e[0]) && typeof e[1] === 'string');

async function load(path: string): Promise<SharedSettings> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    // Missing or damaged: every browser still has its own copy. Anything else must not
    // be overwritten.
    if (!(err instanceof SyntaxError) && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  return {
    origins: Object.fromEntries(origins(parsed)),
    gitSync: Object.fromEntries(switches(parsed, 'gitSync')),
    fetchNotes: Object.fromEntries(switches(parsed, 'fetchNotes')),
  };
}

async function save(path: string, settings: SharedSettings): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await replaceFile(path, JSON.stringify(settings, null, 2));
}

/** Take in what a browser brings, and return what all browsers share now. */
export async function syncSettings(request: SettingsRequest, path = sharedSettingsPath()): Promise<SharedSettings> {
  const shared = await load(path);
  const before = JSON.stringify(shared);

  // Joining only fills gaps. Where browsers disagree, each keeps its folder for the site,
  // and a switch stays on only if it was on in all of them.
  for (const [origin, folder] of origins(request.join)) {
    if (!(origin in shared.origins) && validateChosenFolder(folder) !== null) shared.origins[origin] = folder;
  }
  for (const key of ['gitSync', 'fetchNotes'] as const) {
    for (const [folder, on] of switches(request.join, key)) shared[key][folder] = on && (shared[key][folder] ?? true);
    for (const [folder, on] of switches(request.set, key)) shared[key][folder] = on;
  }

  if (JSON.stringify(shared) !== before) await save(path, shared);
  return shared;
}

/** The user picked this folder for this site in the system's dialog. */
export async function rememberFolder(origin: string, folder: string, path = sharedSettingsPath()): Promise<void> {
  if (!isOrigin(origin)) return;
  const shared = await load(path);
  shared.origins[origin] = folder;
  await save(path, shared);
}
