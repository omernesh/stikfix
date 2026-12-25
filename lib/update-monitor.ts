/**
 * Keeps the extension up to date. Two kinds of copies need it:
 *  - installed by the browser (policy or store): the browser downloads the new
 *    version once asked, then reports it through onUpdateAvailable;
 *  - loaded by hand ("Load unpacked"): the browser never updates these, but it reads
 *    their files from disk, so newer files there only need a reload.
 *
 * A reload cuts the review UI off from the extension, so it waits for open notes.
 * No chrome API here: everything comes in through UpdateDeps, for node:test.
 */

export interface UpdateDeps {
  currentVersion(): string;
  /** Ask the browser to look for an update; it reports one through onUpdateAvailable. */
  askBrowser(): Promise<unknown>;
  /** Version in the manifest.json on disk. */
  versionOnDisk(): Promise<string>;
  /** Is a note being written in any tab? */
  isWriting(): Promise<boolean>;
  reload(): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** Below the 30 s after which an idle service worker stops, and the browser installs the update. */
export const WRITING_POLL_MS = 10_000;
/** How often a host that is newer than the extension triggers another check. */
export const HOST_CHECK_MS = 60_000;
/** New files may still be being copied when the new manifest.json is already there. */
export const SETTLE_MS = 5_000;

/** Numeric MAJOR.MINOR.PATCH comparison; anything unreadable is never newer. */
export function isNewer(candidate: string | null | undefined, current: string): boolean {
  if (!candidate || !/^\d+(\.\d+)*$/.test(candidate)) return false;
  const a = candidate.split('.').map(Number);
  const b = current.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

export function createUpdateMonitor(deps: UpdateDeps) {
  let applying: Promise<void> | null = null;
  let lastHostCheck = -Infinity;

  async function waitAndReload(): Promise<void> {
    while (await deps.isWriting()) await deps.sleep(WRITING_POLL_MS);
    deps.reload();
  }

  /** Install the waiting update as soon as no note is open. */
  function apply(): Promise<void> {
    applying ??= waitAndReload().finally(() => {
      applying = null;
    });
    return applying;
  }

  async function newerOnDisk(): Promise<boolean> {
    try {
      return isNewer(await deps.versionOnDisk(), deps.currentVersion());
    } catch {
      return false; // manifest.json is missing or half written
    }
  }

  /** Look for an update once, and install it if this copy's files are already newer. */
  async function check(): Promise<void> {
    await deps.askBrowser().catch(() => undefined); // offline, throttled or loaded by hand
    if (!(await newerOnDisk())) return;
    await deps.sleep(SETTLE_MS);
    if (await newerOnDisk()) await apply();
  }

  /**
   * Every answer of a host carries its version. A newer host means that stikfix was just
   * updated, so do not wait for the hourly check. Pages ask the host every few seconds.
   */
  async function hostSeen(version: string | null | undefined): Promise<void> {
    if (!isNewer(version, deps.currentVersion())) return;
    if (deps.now() - lastHostCheck < HOST_CHECK_MS) return;
    lastHostCheck = deps.now();
    await check();
  }

  return { check, apply, hostSeen };
}
