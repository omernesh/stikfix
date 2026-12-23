/**
 * Pure host-identity helpers: which running host serves which project.
 *
 * A host's identity is its project ROOT. Its port is reused by other hosts after
 * a restart, and its name is only the folder's basename (two projects can share
 * it), so neither is enough on its own to decide where a note goes.
 *
 * ZERO chrome/wxt imports — unit-testable with node:test.
 */

import { rootFromNotesDir } from './path-utils.js';
import type { HostEntry } from './types.js';

/** Comparable form of an absolute path: '/' separators, no trailing separator, case-folded on Windows. */
export function canonicalPath(p: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
  // A backslash is a legal filename character on POSIX — only fold it for Windows paths.
  const unified = (windows ? p.replace(/\\/g, '/') : p).replace(/\/+$/, '');
  return windows ? unified.toLowerCase() : unified;
}

/** True when both paths are known and name the same directory. */
export function samePath(a: string | undefined | null, b: string | undefined | null): boolean {
  return !!a && !!b && canonicalPath(a) === canonicalPath(b);
}

/** Project root of a host: as reported by /status, else derived from its notesDir. */
export function hostRoot(host: Pick<HostEntry, 'root' | 'notesDir'>): string | undefined {
  return host.root || rootFromNotesDir(host.notesDir);
}

/**
 * Pick the paired (token-bearing) host that writes notes for a folder-mapped
 * origin: the folder's own host, else one whose port is still valid, else any.
 */
export function pickHostForFolder(
  registry: Record<string, HostEntry>,
  tokens: Record<string, string>,
  folder: string,
): HostEntry | null {
  const paired = Object.keys(registry)
    .map((name) => ({ ...registry[name], token: tokens[name] ?? registry[name].token ?? null }))
    .filter((h) => h.token);
  return (
    paired.find((h) => samePath(hostRoot(h), folder)) ??
    paired.find((h) => h.port > 0) ??
    paired[0] ??
    null
  );
}

/**
 * Find the live host that should serve a request intended for `wanted`.
 *
 * With a `targetDir` any live host will do, because the host confines the write
 * to that folder. Without one the note lands in the host's OWN project, so only
 * the wanted project's host qualifies: returning another one would silently file
 * the note under the wrong project.
 */
export function findLiveHost(
  live: HostEntry[],
  wanted: HostEntry,
  targetDir?: string,
): HostEntry | null {
  const own =
    live.find((h) => samePath(hostRoot(h), hostRoot(wanted))) ??
    // The name decides only when a folder is unknown: two projects can share it.
    live.find((h) => h.name === wanted.name && !(hostRoot(h) && hostRoot(wanted)));
  if (targetDir === undefined) return own ?? null;
  return (
    live.find((h) => samePath(hostRoot(h), targetDir)) ??
    own ??
    live.find((h) => h.port === wanted.port) ??
    live[0] ??
    null
  );
}
