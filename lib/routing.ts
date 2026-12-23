/**
 * Pure routing and registry-reconciliation functions for stikfix.
 *
 * ZERO chrome/wxt imports — these functions operate on plain TypeScript objects
 * and are fully unit-testable with node:test without any Chrome API.
 */

import { hostRoot, samePath } from './host-match.js';
import { basenameOf, rootFromNotesDir as parentOf } from './path-utils.js';
import type { HostEntry, StorageState } from './types.js';

// ---------------------------------------------------------------------------
// resolveRoute — D-06 routing resolution order
// ---------------------------------------------------------------------------

/**
 * Resolve an active tab's origin to a HostEntry using the locked D-06 order:
 *   Step 1 — A discovered host that advertises this origin in its origins[].
 *   Step 2 — A persisted origin → host-name mapping in state.originMap.
 *   Step 3 — Page self-id (handled by SW via scripting.executeScript; not here).
 *   Step 4 — null → caller triggers one-time dropdown.
 *
 * The returned HostEntry always carries the token from state.tokens (the
 * authoritative per-host token store), overriding any stale value in the
 * registry entry.
 *
 * @returns The matched HostEntry (with live token) or null if no route found.
 */
export function resolveRoute(
  origin: string,
  state: StorageState,
  opts: { singleHostFallback?: boolean } = {}
): HostEntry | null {
  // Step 1: a registry host that explicitly lists this origin
  const byAdvertised = Object.values(state.registry).find(
    (h) => h.origins.includes(origin)
  );
  if (byAdvertised) {
    return {
      ...byAdvertised,
      token: state.tokens[byAdvertised.name] ?? byAdvertised.token ?? null,
    };
  }

  // Step 2: persisted origin → host-name map
  const mappedName = state.originMap[origin];
  if (mappedName && state.registry[mappedName]) {
    const h = state.registry[mappedName];
    return {
      ...h,
      token: state.tokens[mappedName] ?? h.token ?? null,
    };
  }

  // Step 2.5: single-host auto-select — if exactly one host is known, route to
  // it without asking. One project is unambiguous, so there is no dropdown to
  // show. Applies uniformly to GET_ROUTE, SEND_ANNOTATION and ENTER_REVIEW.
  //
  // D-04: callers in the folder-aware path pass { singleHostFallback: false } so
  // an unmapped origin falls through to null → needs-folder (the OS folder
  // dialog) instead of silently routing to the one host's --root.
  const knownNames = Object.keys(state.registry);
  if (opts.singleHostFallback !== false && knownNames.length === 1) {
    const only = state.registry[knownNames[0]];
    return {
      ...only,
      token: state.tokens[only.name] ?? only.token ?? null,
    };
  }

  // Step 3 / Step 4: not found — caller handles self-id probe or dropdown
  return null;
}

// ---------------------------------------------------------------------------
// withRegistryNames — one name per project folder
// ---------------------------------------------------------------------------

/**
 * Give each discovered host the name the extension knows its project by.
 *
 * A host's own name is usually just its folder's name, so D:\\a\\app and D:\\b\\app
 * are both "app". Routes and tokens are stored by name; letting the second one
 * take over the name would send the first one's notes to it. A known folder keeps
 * its name; a newcomer whose name is taken becomes "app (b)".
 */
export function withRegistryNames(
  registry: Record<string, HostEntry>,
  discovered: HostEntry[],
): HostEntry[] {
  const known: Record<string, HostEntry> = { ...registry };
  return discovered.map((host) => {
    const root = hostRoot(host);
    const isFree = (name: string) => {
      const owner = known[name] && hostRoot(known[name]);
      return !owner || !root || samePath(owner, root);
    };
    // Its own name first, so a host restarted with another --name is found under it.
    const name =
      (isFree(host.name) ? host.name : undefined) ??
      Object.keys(known).find((n) => samePath(hostRoot(known[n]), root)) ??
      [`${host.name} (${basenameOf(parentOf(root))})`].find(isFree) ??
      `${host.name} (${root})`;
    known[name] = { ...host, name };
    return known[name];
  });
}

// ---------------------------------------------------------------------------
// reconcileRegistry — EXT-10 name+origin re-bind on SW wake
// ---------------------------------------------------------------------------

/**
 * Merge a fresh discovery result into the persisted registry.
 *
 * Rules:
 *  - Hosts are named by withRegistryNames, so a namesake never replaces a project.
 *  - A discovered host with the same name REPLACES the persisted entry's
 *    port/origins/notesDir (the host may have restarted on a new port).
 *  - The persisted/user-entered token is PRESERVED from `tokens[name]`,
 *    falling back to the existing registry entry's token.
 *  - A newly discovered host name is ADDED to the result.
 *  - A persisted host NOT found in this discovery is kept (it may be
 *    temporarily offline), but if a discovered host now holds its port, that
 *    port is reset to 0: sending there would reach the wrong project.
 *
 * @param persisted - The current registry from storage (name → HostEntry).
 * @param found - Fresh HostEntry list from discoverHosts().
 * @param tokens    - The sfxTokens map (name → token string) from storage.
 * @returns         A new registry record (does not mutate inputs).
 */
export function reconcileRegistry(
  persisted: Record<string, HostEntry>,
  found: HostEntry[],
  tokens: Record<string, string>
): Record<string, HostEntry> {
  const discovered = withRegistryNames(persisted, found);
  const result: Record<string, HostEntry> = { ...persisted };
  const livePorts = new Set(discovered.map((h) => h.port));
  const liveNames = new Set(discovered.map((h) => h.name));

  for (const [name, entry] of Object.entries(persisted)) {
    if (!liveNames.has(name) && livePorts.has(entry.port)) {
      result[name] = { ...entry, port: 0 };
    }
  }

  for (const host of discovered) {
    result[host.name] = {
      ...host,
      // Prefer the token from the dedicated tokens map; fall back to whatever
      // the registry had (could be null for a brand-new host).
      token: tokens[host.name] ?? persisted[host.name]?.token ?? null,
    };
  }

  return result;
}
