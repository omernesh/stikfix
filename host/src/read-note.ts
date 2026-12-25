/**
 * Note read/list/edit/delete service for stikfix-host.
 * HOST-14/15/16: resolveSerialFile, listAnnotations, editNote, deleteNote
 *
 * matchesUrlPath is IMPORTED from lib/pin-position.ts (single source of truth —
 * do NOT redefine inline; lib/pin-position.ts is the authoritative implementation).
 *
 * All file operations are path-confined via isInsideDir from security.ts (T-06-02).
 * Throws {statusCode:404} when serial doesn't resolve (D-06).
 * Throws {statusCode:403} when resolved path fails isInsideDir guard.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { readFile, rm, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { parse as yamlParse, stringify as yamlStringify } from 'yaml';
import { isInsideDir } from './security.js';
import { replaceFile } from './safe-write.js';
import { matchesUrlPath } from '../../lib/pin-position.js';

// ---------------------------------------------------------------------------
// PinDescriptor — the shape returned by listAnnotations
// ---------------------------------------------------------------------------

export interface PinDescriptor {
  serial: string;
  mode: 'free' | 'element';
  status: string;
  url: string;
  text: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
  /** Free-note viewport coords — from fm['note_position'], the CANONICAL key (D-03).
   *  Property name MUST match the extension consumer (pin.ts/_positionPin reads
   *  `note_position` off the wire); a `viewportCoords` name here silently breaks
   *  free-pin placement end-to-end. */
  note_position?: { x: number; y: number };
  screenshots: string[];
  /** AI reply written by the review-notes skill — from fm['reply'] */
  reply?: string;
  /** Commit hash / PR ref the fix landed in — from fm['fixed_in'] (snake_case) */
  fixedIn?: string;
}

// ---------------------------------------------------------------------------
// Note parsing
// ---------------------------------------------------------------------------

/**
 * Split a note into frontmatter and body, or return null when it is not a note.
 *
 * Notes are edited by agents and synced through git, so tolerate CRLF line
 * endings and never throw on broken YAML: one bad file must not hide every pin.
 */
function parseNote(content: string): { fm: Record<string, unknown>; body: string } | null {
  const text = content.replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) return null;
  let fm: unknown;
  try {
    fm = yamlParse(match[1]);
  } catch {
    return null;
  }
  if (!fm || typeof fm !== 'object' || Array.isArray(fm)) return null;
  return { fm: fm as Record<string, unknown>, body: text.slice(match[0].length) };
}

/**
 * Split a body into the developer's comment and the sections the host generated
 * after it (see buildNoteBody). The markers include the line that always follows
 * each heading, so a comment that merely uses the same heading is not cut.
 */
function splitBody(body: string): { comment: string; generated: string } {
  const at = body.search(/(?:^|\n)(?:## Element context\n+- \*\*Selector:\*\*|### Screenshots\n+!\[)/);
  if (at < 0) return { comment: body.trim(), generated: '' };
  return { comment: body.slice(0, at).trim(), generated: body.slice(at).trimStart() };
}

// ---------------------------------------------------------------------------
// resolveSerialFile — find a note file by its leading 4-digit serial
// ---------------------------------------------------------------------------

/** Note id = filename without its extension, e.g. `0007-20260603-100000`. */
function noteId(file: string): string {
  return file.replace(/\.read\.md$|\.md$/, '');
}

/** Leading serial of a note filename, zero-padding intact. */
function serialOf(file: string): string {
  return file.match(/^\d{4,}(?=-)/)?.[0] ?? file.slice(0, 4);
}

/**
 * Find a note (*.md or *.read.md) by its serial or by its full note id.
 * Returns the absolute path, or null when there is no match.
 *
 * Two computers can each create a note 0007 and meet through git. The serial then
 * names two files, so it is refused (409) rather than editing or deleting
 * whichever comes first; listAnnotations hands out full ids for such notes.
 */
export function resolveSerialFile(notesDir: string, serial: string): string | null {
  const notes = readdirSync(notesDir).filter((f) => f.endsWith('.md'));
  const exact = notes.find((f) => noteId(f) === serial);
  if (exact) return join(notesDir, exact);
  const matches = notes.filter((f) => f.startsWith(serial + '-'));
  if (matches.length > 1) {
    throw Object.assign(
      new Error(`there are ${matches.length} notes numbered ${serial} — reload the page and try again`),
      { statusCode: 409 },
    );
  }
  return matches.length === 1 ? join(notesDir, matches[0]) : null;
}

// ---------------------------------------------------------------------------
// Notes kept in memory
// ---------------------------------------------------------------------------

/** What a listing needs from one note, or null when the file is not a note. */
type ListedNote = { read: boolean; pin: Omit<PinDescriptor, 'serial'> } | null;

/** Parsed notes per folder and file name, each with the file state it was read from. */
const noteCache = new Map<string, Map<string, { state: string; note: ListedNote }>>();

/**
 * A file that changed this recently is read again every time: a second change could leave
 * the same time and size behind. Some file systems only keep time in steps of 2 seconds.
 */
const SETTLED_MS = 3000;

/**
 * Read one note, from memory when the file has not changed since. Every open tab lists its
 * notes every four seconds, and reading them all each time held up everything else (#45).
 */
function readListed(
  dir: string,
  file: string,
  cached: Map<string, { state: string; note: ListedNote }>,
  now: number,
): ListedNote {
  const path = join(dir, file);
  const st = statSync(path);
  // ctime and ino also catch a tool that swaps the file but keeps its modification time.
  const state = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}`;
  const known = cached.get(file);
  if (known?.state === state) return known.note;
  const note = toListed(readFileSync(path, 'utf8'));
  if (now - Math.max(st.mtimeMs, st.ctimeMs) > SETTLED_MS) cached.set(file, { state, note });
  else cached.delete(file);
  return note;
}

function toListed(content: string): ListedNote {
  const note = parseNote(content);
  // Notes without a string url field are not listed.
  if (!note || typeof note.fm['url'] !== 'string') return null;
  const { fm } = note;
  return {
    read: fm['status'] === 'read',
    pin: {
      mode: (fm['mode'] as 'free' | 'element') ?? 'free',
      status: (fm['status'] as string) ?? 'unread',
      url: note.fm['url'],
      // The WHOLE comment, not its first line: the extension pre-fills its editor
      // with this text, so anything left out here is deleted when the user saves.
      text: splitBody(note.body).comment,
      selector: typeof fm['selector'] === 'string' ? fm['selector'] : undefined,
      rect: fm['rect'] as PinDescriptor['rect'],
      // CANONICAL KEY: note_position — D-03 (same name on disk, descriptor, and wire)
      note_position: fm['note_position'] as PinDescriptor['note_position'],
      screenshots: Array.isArray(fm['screenshots']) ? (fm['screenshots'] as string[]) : [],
      reply: typeof fm['reply'] === 'string' ? fm['reply'] : undefined,
      fixedIn: typeof fm['fixed_in'] === 'string' ? fm['fixed_in'] : undefined,
    },
  };
}

// ---------------------------------------------------------------------------
// listAnnotations — list all notes whose URL path matches the given page URL
// ---------------------------------------------------------------------------

/**
 * Read all *.md files in notesDir, parse their YAML frontmatter, and return a
 * PinDescriptor for each note whose `url` pathname matches `pageUrl` (D-02).
 *
 * When `opts.allUrls` is true the per-note URL-path match is skipped, so notes
 * from ALL pages are returned (project-wide listing). A note still needs a
 * string `url` field to be included. The read/.read.md exclusion and the
 * `status === 'read'` skip apply identically in both modes — read notes are
 * never returned regardless of `allUrls`.
 *
 * Serial is extracted from the filename — NEVER from fm['id'] which loses
 * zero-padding (RESEARCH.md Pitfall 7).
 *
 * CANONICAL: reads fm['note_position'] into the note_position descriptor field —
 * the SAME key that buildFrontmatter writes AND the extension consumer reads off
 * the wire. Do NOT use alternative key names (a mismatch breaks free-pin placement).
 * A note that cannot be read is left out and reported to `opts.onUnreadable`: one file that
 * OneDrive cannot fetch must not hide all the others.
 *
 * Also maps fm['reply'] → reply and fm['fixed_in'] → fixedIn (snake_case → camelCase).
 */
export function listAnnotations(
  notesDir: string,
  pageUrl: string,
  opts?: { allUrls?: boolean; includeDone?: boolean; onUnreadable?: (file: string) => void; now?: number },
): PinDescriptor[] {
  // Read notes must not produce pins. The review-notes skill marks a note done
  // two ways (belt-and-suspenders): it renames the file to `*.read.md` AND sets
  // `status: read` in the frontmatter. Exclude both here so a marked-read note's
  // pin disappears on the next refresh. The filename check is the robust primary
  // signal (works even if the frontmatter status is stale or missing).
  const allNotes = readdirSync(notesDir).filter((f) => f.endsWith('.md'));
  const files = allNotes.filter((f) => opts?.includeDone || !f.endsWith('.read.md'));
  // Count archived notes too: resolveSerialFile sees them as well.
  const serialCounts = new Map<string, number>();
  for (const f of allNotes) serialCounts.set(serialOf(f), (serialCounts.get(serialOf(f)) ?? 0) + 1);
  const pins: PinDescriptor[] = [];

  const cached = noteCache.get(notesDir) ?? new Map<string, { state: string; note: ListedNote }>();
  noteCache.set(notesDir, cached);
  if (cached.size > 0) {
    const present = new Set(allNotes);
    for (const file of cached.keys()) if (!present.has(file)) cached.delete(file);
  }

  for (const file of files) {
    // A serial used by several notes cannot identify one — use the full id instead.
    const serial = serialCounts.get(serialOf(file)) === 1 ? serialOf(file) : noteId(file);
    let note: ListedNote;
    try {
      note = readListed(notesDir, file, cached, opts?.now ?? Date.now());
    } catch (err) {
      // Gone since the folder was listed: renamed or deleted, which is no problem.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') opts?.onUnreadable?.(file);
      continue;
    }
    if (!note) continue;

    // Skip notes explicitly marked read in frontmatter (secondary signal —
    // catches an in-place status flip that did not rename the file).
    if (!opts?.includeDone && note.read) continue;

    // D-02: path-only URL match (query string ignored). Skipped for project-wide
    // listing (opts.allUrls) so notes from every page are returned.
    if (!opts?.allUrls && !matchesUrlPath(note.pin.url, pageUrl)) continue;

    pins.push({ serial, ...note.pin });
  }

  return pins;
}

// ---------------------------------------------------------------------------
// editNote — replace the note body; set status:unread; preserve frontmatter+screenshots
// ---------------------------------------------------------------------------

/**
 * Replace the developer's comment for the given serial. Preserves the YAML
 * frontmatter (with status updated to 'unread') and the generated element
 * context and screenshots sections.
 *
 * Throws {statusCode:404} when serial doesn't resolve.
 * Throws {statusCode:403} when resolved path fails isInsideDir guard (T-06-02).
 *
 * D-04: editing an already-read note re-marks it unread (you changed it).
 *
 * `base` is the comment the edit began with. When the note no longer says that, because an
 * agent, another computer or a second tab changed it, nothing is written and the comment it
 * has now is returned. Extensions up to 1.8.0 send no base; their edits always win.
 */
export async function editNote(
  notesDir: string,
  serial: string,
  newComment: string,
  base?: string,
): Promise<{ changedTo?: string }> {
  const mdPath = resolveSerialFile(notesDir, serial);
  if (!mdPath) {
    throw Object.assign(new Error('not found'), { statusCode: 404 });
  }
  if (!isInsideDir(notesDir, mdPath)) {
    throw Object.assign(new Error('forbidden'), { statusCode: 403 });
  }

  const note = parseNote(await readFile(mdPath, 'utf8'));
  if (!note) {
    throw Object.assign(new Error('malformed note: no valid frontmatter'), { statusCode: 400 });
  }

  const { comment, generated } = splitBody(note.body);
  if (base !== undefined && comment !== base.trim() && comment !== newComment.trim()) return { changedTo: comment };

  note.fm['status'] = 'unread';
  const newFmBlock = '---\n' + yamlStringify(note.fm) + '---\n';
  const newBody = newComment + '\n' + (generated ? '\n' + generated : '');

  await replaceFile(mdPath, newFmBlock + newBody);
  return {};
}

// ---------------------------------------------------------------------------
// deleteNote — remove the .md file and any +N.png screenshots
// ---------------------------------------------------------------------------

/**
 * Hard-delete the note file and its associated screenshot PNGs.
 * Base name stripping handles both *.md and *.read.md (Pitfall 5 / RESEARCH.md).
 *
 * Throws {statusCode:404} when serial doesn't resolve.
 * Throws {statusCode:403} when resolved path fails isInsideDir guard (T-06-02).
 *
 * Every rm is guarded by isInsideDir — no path traversal (T-06-01/02).
 */
export async function deleteNote(
  notesDir: string,
  serial: string,
): Promise<void> {
  const mdPath = resolveSerialFile(notesDir, serial);
  if (!mdPath) {
    throw Object.assign(new Error('not found'), { statusCode: 404 });
  }
  if (!isInsideDir(notesDir, mdPath)) {
    throw Object.assign(new Error('forbidden'), { statusCode: 403 });
  }

  // Strip both .md and .read.md extensions to get the base name for PNG glob (Pitfall 5)
  const base = noteId(basename(mdPath));

  // Remove the .md file
  await rm(mdPath);

  // Find and remove associated +N.png screenshots
  const dirEntries = await readdir(notesDir);
  const pngs = dirEntries.filter(f => f.startsWith(base + '+') && f.endsWith('.png'));
  for (const png of pngs) {
    const pngPath = join(notesDir, png);
    // isInsideDir guard on every rm — non-negotiable (T-06-02)
    if (isInsideDir(notesDir, pngPath)) {
      await rm(pngPath);
    }
  }
}
