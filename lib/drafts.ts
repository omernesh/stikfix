/**
 * Unsent notes and unsaved edits, kept in the browser until they are sent or discarded.
 *
 * One draft per page for a new note, and one per note for an edit. No DOM or chrome calls
 * here: the caller passes the storage in.
 */

import type { ElementContext } from './types.js';

export interface Draft {
  text: string;
  /** Screenshots taken by hand. */
  shots: { kind: string; dataUrl: string }[];
  /** Set for an element note. */
  element?: ElementContext;
  /** For an edit: the note's text when the edit began. */
  base?: string;
  /** Lets the host recognize a note that was sent although the reply never arrived. */
  requestId?: string;
  savedAt: number;
}

/** The part of chrome.storage.local that drafts need. */
export interface DraftArea {
  get(key: string | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const PREFIX = 'sfxDraft:';
const SAVE_DELAY_MS = 300;
/** The browser gives an extension 10 MB in all, which the settings share. */
const MAX_SHOTS_CHARS = 2_000_000;
/** The same for the screenshots of all drafts together. */
const MAX_ALL_SHOTS_CHARS = 4_000_000;
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** A new note belongs to the full address: ?id=1 and ?id=2 can be different things. */
export function draftKey(pageUrl: string, serial?: string): string {
  const { origin, pathname, search } = new URL(pageUrl);
  return PREFIX + origin + pathname + (serial === undefined ? search : `#${serial}`);
}

/**
 * What to do with a kept edit when its note is opened. Serials are used again after a delete,
 * and an agent may have changed the note, so the draft counts only for the text it began with.
 */
export function editToRestore(draft: Draft | null, current: string): 'none' | 'restore' | 'outdated' {
  if (!draft || draft.text === current) return 'none';
  return draft.base === current ? 'restore' : 'outdated';
}

const shotsSize = (draft: Pick<Draft, 'shots'>): number =>
  draft.shots.reduce((sum, shot) => sum + shot.dataUrl.length, 0);

/** Take the screenshots of the oldest other drafts away until `needed` more fit. */
async function makeRoom(area: DraftArea, needed: number, except: string): Promise<void> {
  const others = Object.entries(await area.get(null))
    .filter(([key, value]) => key.startsWith(PREFIX) && key !== except && Array.isArray((value as Draft).shots))
    .map(([key, value]) => [key, value as Draft] as const)
    .sort(([, a], [, b]) => a.savedAt - b.savedAt);
  let total = needed + others.reduce((sum, [, draft]) => sum + shotsSize(draft), 0);
  for (const [key, draft] of others) {
    if (total <= MAX_ALL_SHOTS_CHARS) return;
    if (draft.shots.length === 0) continue;
    total -= shotsSize(draft);
    await area.set({ [key]: { ...draft, shots: [] } });
  }
}

export async function loadDraft(area: DraftArea, key: string): Promise<Draft | null> {
  const draft = (await area.get(key).catch(() => ({}) as Record<string, unknown>))[key] as Draft | undefined;
  return draft && typeof draft.text === 'string' && Array.isArray(draft.shots) ? draft : null;
}

/** Drops drafts that nobody came back to. */
export async function pruneDrafts(area: DraftArea, now: number): Promise<void> {
  const old = Object.entries(await area.get(null))
    .filter(([key, value]) => key.startsWith(PREFIX) && !(now - (value as Draft).savedAt < MAX_AGE_MS))
    .map(([key]) => key);
  if (old.length > 0) await area.remove(old);
}

export interface DraftKeeper {
  /** Something was typed or captured: save shortly. */
  changed(): void;
  /** Save now, if anything is waiting to be saved. */
  flush(): void;
  /** Sent, saved or discarded: forget the draft for good. */
  clear(): void;
  /** Resolves when all writes so far are done. */
  settled(): Promise<void>;
}

/**
 * Saves what `read` returns under `key()`. When the address changes under an open note, the
 * draft moves along, unless another draft is already kept there.
 */
export function createDraftKeeper(
  area: DraftArea,
  key: () => string,
  read: () => Omit<Draft, 'savedAt'>,
): DraftKeeper {
  let current = key();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleared = false;
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (job: () => Promise<void>): void => {
    // Storage fails when the extension was updated under the page or the space is used up.
    queue = queue.then(job).catch(() => undefined);
  };

  async function save(draft: Omit<Draft, 'savedAt'>, wanted: string): Promise<void> {
    if (cleared) return;
    if (draft.text.trim() === '' && draft.shots.length === 0) return area.remove(current);
    if (wanted !== current && !(await loadDraft(area, wanted))) {
      await area.remove(current);
      current = wanted;
    }
    const full: Draft = { ...draft, shots: shotsSize(draft) > MAX_SHOTS_CHARS ? [] : draft.shots, savedAt: Date.now() };
    if (full.shots.length > 0) await makeRoom(area, shotsSize(full), current);
    try {
      await area.set({ [current]: full });
    } catch {
      await area.set({ [current]: { ...full, shots: [] } });
    }
  }

  function flush(): void {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    const draft = read();
    const wanted = key();
    enqueue(() => save(draft, wanted));
  }

  return {
    changed() {
      if (!cleared) timer ??= setTimeout(flush, SAVE_DELAY_MS);
    },
    flush,
    clear() {
      cleared = true;
      clearTimeout(timer);
      timer = undefined;
      enqueue(() => area.remove(current));
    },
    settled: () => queue,
  };
}
