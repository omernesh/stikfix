/**
 * Unsent notes and unsaved edits, kept in the browser until they are sent or discarded.
 *
 * Every open note has a draft of its own, so two tabs on one page never touch each other's.
 * No DOM or chrome calls here: the caller passes the storage in.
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
  /** Tells drafts apart, and lets the host recognize a note whose reply never arrived. */
  requestId: string;
  /** Where it was kept last, see draftPlace(). */
  place: string;
  /** The tab it was written in. */
  tabId?: number;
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

/** Not crypto.randomUUID: it does not exist on plain-http pages. */
export const newRequestId = (): string =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join('-');

/**
 * Where drafts belong: a page, or a note that is being edited.
 * A new note belongs to the full address: ?id=1 and ?id=2 can be different things.
 */
export function draftPlace(pageUrl: string, serial?: string): string {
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

const keyOf = (place: string, requestId: string): string => `${place}|${requestId}`;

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

async function draftsAt(area: DraftArea, place: string): Promise<[key: string, draft: Draft][]> {
  const all = await area.get(null).catch(() => ({}) as Record<string, unknown>);
  return (Object.entries(all) as [string, Draft | undefined][]).filter(
    (entry): entry is [string, Draft] => {
      const [key, draft] = entry;
      return !!draft && typeof draft.text === 'string' && Array.isArray(draft.shots) &&
        typeof draft.requestId === 'string' && key === keyOf(place, draft.requestId);
    },
  );
}

/** Which tab asks, and which other tabs still have their notes for this page. */
export interface DraftTabs {
  tabId?: number;
  busy: number[];
}

/**
 * The draft to go on with: the last one of this tab, else the last one that no other tab still
 * has. It belongs to this tab from then on.
 */
export async function takeDraft(area: DraftArea, place: string, { tabId, busy }: DraftTabs): Promise<Draft | null> {
  const isMine = (draft: Draft) => tabId !== undefined && draft.tabId === tabId;
  const found = (await draftsAt(area, place))
    .filter(([, draft]) => isMine(draft) || draft.tabId === undefined || !busy.includes(draft.tabId))
    .sort(([, a], [, b]) => Number(isMine(b)) - Number(isMine(a)) || b.savedAt - a.savedAt)[0];
  if (!found) return null;
  const [key, draft] = found;
  if (!isMine(draft)) await area.set({ [key]: { ...draft, tabId } }).catch(() => undefined);
  return draft;
}

/** The note is deleted: its number can be given to the next one. */
export async function dropDrafts(area: DraftArea, place: string): Promise<void> {
  const keys = (await draftsAt(area, place)).map(([key]) => key);
  if (keys.length > 0) await area.remove(keys);
}

/** Drops drafts that nobody came back to. */
export async function pruneDrafts(area: DraftArea, now: number): Promise<void> {
  const old = Object.entries(await area.get(null))
    .filter(([key, value]) => key.startsWith(PREFIX) && !(now - (value as Draft).savedAt < MAX_AGE_MS))
    .map(([key]) => key);
  if (old.length > 0) await area.remove(old);
}

export type DraftContent = Omit<Draft, 'savedAt' | 'requestId' | 'place' | 'tabId'>;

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
 * Saves what `read` returns as the draft `requestId()` of `place()`. When the address changes
 * under an open note, the draft moves along. `from` is the draft that the note goes on with.
 */
export function createDraftKeeper(
  area: DraftArea,
  place: () => string,
  requestId: () => string,
  read: () => DraftContent,
  tabId?: number,
  from?: Pick<Draft, 'place' | 'requestId'>,
): DraftKeeper {
  let current = from && keyOf(from.place, from.requestId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleared = false;
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (job: () => Promise<void>): void => {
    // Storage fails when the extension was updated under the page or the space is used up.
    queue = queue.then(job).catch(() => undefined);
  };

  async function save(draft: Omit<Draft, 'savedAt'>, wanted: string): Promise<void> {
    if (cleared) return;
    if (draft.text.trim() === '' && draft.shots.length === 0) return area.remove(current ?? wanted);
    if (current !== undefined && current !== wanted) await area.remove(current);
    current = wanted;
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
    const draft = { ...read(), requestId: requestId(), place: place(), tabId };
    const wanted = keyOf(draft.place, draft.requestId);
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
      const wanted = keyOf(place(), requestId());
      enqueue(() => area.remove(current ?? wanted));
    },
    settled: () => queue,
  };
}
