/**
 * WXT storage.defineItem definitions for the stikfix extension.
 * Uses chrome.storage.local via WXT's typed wrapper.
 *
 * NOTE: This file imports from 'wxt/utils/storage' and is intentionally
 * excluded from tsconfig.lib.json (node:test compile path) because wxt is
 * not resolvable in a plain Node.js context.
 */

import { storage } from 'wxt/utils/storage';
import { migrateGitSync, type GitSyncMap } from './git-sync-prefs.js';
import type { HostEntry, RecentProject, StorageState } from './types.js';

// ---------------------------------------------------------------------------
// Named storage items
// ---------------------------------------------------------------------------

/** Host registry: name → HostEntry */
export const sfxRegistry = storage.defineItem<Record<string, HostEntry>>(
  'local:sfxRegistry',
  { fallback: {} }
);

/** Per-host auth tokens: name → token string */
export const sfxTokens = storage.defineItem<Record<string, string>>(
  'local:sfxTokens',
  { fallback: {} }
);

/** Origin → host name mapping (persisted after one-time dropdown selection) */
export const sfxOriginMap = storage.defineItem<Record<string, string>>(
  'local:sfxOriginMap',
  { fallback: {} }
);

/**
 * Extension preferences.
 *
 * `reviewMode` is keyed by tabId (gone once the tab closes). `gitSync` is keyed by
 * project folder; read it through loadGitSync() and see lib/git-sync-prefs.ts.
 */
export const sfxPrefs = storage.defineItem<{
  reviewMode: Record<string, boolean>;
  showHints: boolean;
  gitSync: Record<string, boolean>;
  /** "Fetch teammates' notes", per project folder like gitSync. Missing means off. */
  fetchNotes?: Record<string, boolean>;
}>(
  'local:sfxPrefs',
  // showHints defaults ON; gitSync defaults to {} (opt-in, OFF per project
  // until the owner checks the box). Note: prefs persisted before these
  // fields existed will lack them — read sites must treat missing as default
  // (prefs.showHints !== false; prefs.gitSync?.[key] === true).
  { fallback: { reviewMode: {}, showHints: true, gitSync: {} } }
);

/** Recently-used projects (most-recent-first, capped at 8) — Features 3 & 4 */
export const sfxRecent = storage.defineItem<RecentProject[]>('local:sfxRecent', {
  fallback: [],
});

/** A note was saved in this browser, or the first-time hint on the page was closed. */
export const sfxKnowsNotes = storage.defineItem<boolean>('local:sfxKnowsNotes', { fallback: false });

/** The page after installing has been opened. */
export const sfxWelcomed = storage.defineItem<boolean>('local:sfxWelcomed', { fallback: false });

// ---------------------------------------------------------------------------
// Convenience loader
// ---------------------------------------------------------------------------

/**
 * Load all storage keys in parallel and return a typed StorageState.
 * Call at the TOP of every SW message handler — never rely on module-level cache
 * (the MV3 service worker is recycled after ~30s idle; globals are zeroed).
 */
export async function loadStorageState(): Promise<StorageState> {
  const [registry, tokens, originMap, prefs, recent] = await Promise.all([
    sfxRegistry.getValue(),
    sfxTokens.getValue(),
    sfxOriginMap.getValue(),
    sfxPrefs.getValue(),
    sfxRecent.getValue(),
  ]);
  return { registry, tokens, originMap, prefs, recent };
}

/** The git-sync switches by folder, converting the per-host ones of older versions. */
export async function loadGitSync(): Promise<GitSyncMap> {
  const prefs = await sfxPrefs.getValue();
  const migrated = migrateGitSync(prefs.gitSync, await sfxRegistry.getValue());
  if (migrated === null) return prefs.gitSync ?? {};
  await sfxPrefs.setValue({ ...prefs, gitSync: migrated });
  return migrated;
}
