/**
 * The "Sync notes to git" switch, stored per project FOLDER.
 *
 * Syncing pushes to that folder's repository, so turning it on for one project
 * must never cover another one, even when the same host writes both.
 *
 * ZERO chrome/wxt imports — unit-testable with node:test.
 */

import { canonicalPath, hostRoot } from './host-match.js';
import { isFolderValue } from './path-utils.js';
import type { HostEntry } from './types.js';

export type GitSyncMap = Record<string, boolean>;

/** The switch is off for a folder that is unknown or was never switched on. */
export function gitSyncEnabled(map: GitSyncMap | undefined, folder: string | undefined): boolean {
  return folder !== undefined && map?.[canonicalPath(folder)] === true;
}

export function withGitSync(map: GitSyncMap | undefined, folder: string, on: boolean): GitSyncMap {
  return { ...map, [canonicalPath(folder)]: on };
}

/**
 * Up to 1.7.1 the switch was stored per host name. Carry each one over to that
 * host's own folder only; one whose folder is unknown is dropped (sync stays off).
 * Returns null when there is nothing to convert.
 */
export function migrateGitSync(
  map: GitSyncMap | undefined,
  registry: Record<string, HostEntry>,
): GitSyncMap | null {
  const entries = Object.entries(map ?? {});
  const byName = entries.filter(([key]) => !isFolderValue(key));
  if (byName.length === 0) return null;

  const migrated: GitSyncMap = Object.fromEntries(entries.filter(([key]) => isFolderValue(key)));
  for (const [name, on] of byName) {
    const root = registry[name] && hostRoot(registry[name]);
    if (root && !(canonicalPath(root) in migrated)) migrated[canonicalPath(root)] = on;
  }
  return migrated;
}
