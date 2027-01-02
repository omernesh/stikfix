/**
 * Keep this browser's folders and switches in step with the ones all browsers share,
 * which the native host holds (host/src/shared-settings.ts).
 *
 * ZERO chrome/wxt imports — storage and native messaging come in as `SettingsIo`.
 */

import { canonicalPath } from './host-match.js';
import { isFolderValue } from './path-utils.js';

export type SwitchName = 'gitSync' | 'fetchNotes';
export type Switches = Record<SwitchName, Record<string, boolean>>;

export interface LocalSettings extends Switches {
  /** origin → project folder, or a host name from older versions */
  originMap: Record<string, string>;
  /** This browser has already brought in what it had. */
  joined: boolean;
  /** Switches changed here that the host has not taken yet. */
  pending: Switches;
}

export interface SettingsIo {
  read(): Promise<LocalSettings>;
  write(settings: LocalSettings): Promise<void>;
  /** One native message; undefined if the host is missing, too old or fails. */
  send(message: object): Promise<unknown>;
}

const noSwitches = (): Switches => ({ gitSync: {}, fetchNotes: {} });

/** What this browser had before it first shared. A folder it uses without a switch is "off". */
function joining(local: LocalSettings) {
  const folders = Object.fromEntries(Object.entries(local.originMap).filter(([, value]) => isFolderValue(value)));
  const used = Object.values(folders).map(canonicalPath);
  const all = (map: Record<string, boolean>) => ({ ...Object.fromEntries(used.map((f) => [f, false])), ...map });
  return { origins: folders, gitSync: all(local.gitSync), fetchNotes: all(local.fetchNotes) };
}

/**
 * Without a host that can share, nothing changes and each browser works on its own.
 * A site that already has a folder here keeps it: sharing only fills gaps, so notes
 * never start to go elsewhere on their own. Switches follow the last change made.
 */
export async function syncShared(io: SettingsIo): Promise<void> {
  const sent = await io.read();
  const reply = (await io.send({
    type: 'SYNC_SETTINGS',
    ...(sent.joined ? {} : { join: joining(sent) }),
    set: sent.pending,
  })) as ({ type?: string; origins?: Record<string, string> } & Switches) | undefined;
  if (reply?.type !== 'SETTINGS') return;

  // Read again: something may have changed while the host was answering.
  const local = await io.read();
  const pending = noSwitches();
  for (const name of ['gitSync', 'fetchNotes'] as const) {
    for (const [folder, on] of Object.entries(local.pending[name])) {
      if (sent.pending[name][folder] !== on) pending[name][folder] = on;
    }
  }
  const next: LocalSettings = {
    originMap: { ...reply.origins, ...local.originMap },
    gitSync: { ...local.gitSync, ...reply.gitSync, ...pending.gitSync },
    fetchNotes: { ...local.fetchNotes, ...reply.fetchNotes, ...pending.fetchNotes },
    joined: true,
    pending,
  };
  // Written only when something changed: the preferences hold more than this.
  if (!isDeepEqual(next, local)) await io.write(next);
}

function isDeepEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a === b;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => isDeepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

/** The user flipped a switch here: keep it, and remember it until the host has it. */
export async function setSwitch(io: SettingsIo, name: SwitchName, folder: string, on: boolean): Promise<void> {
  const local = await io.read();
  const key = canonicalPath(folder);
  await io.write({
    ...local,
    [name]: { ...local[name], [key]: on },
    pending: { ...local.pending, [name]: { ...local.pending[name], [key]: on } },
  });
  await syncShared(io);
}
