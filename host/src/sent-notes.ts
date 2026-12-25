/**
 * Remembers recently written notes by request id, so sending the same note again
 * — the reply was lost, the user pressed Send again — returns the first result
 * instead of writing a second file. Kept in a file, so a restarted host knows them too.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { replaceFile } from './safe-write.js';
import { readState, stateDir, statePath } from './state-files.js';
import type { AnnotationPayload } from './types.js';

export interface SentNote {
  file: string;
  serial: string;
}

const MAX_REMEMBERED = 100;

/**
 * Identity of one send. It includes the content: text or a screenshot added or
 * replaced between two attempts must be written, never dropped as "already sent".
 * The screenshot that stikfix takes of an element is a new one at every attempt, so it does not
 * count. Only that one has a rect: without it, the first one taken by hand is +1.
 */
export function sendKey(notesDir: string, p: AnnotationPayload): string | null {
  if (typeof p.requestId !== 'string' || p.requestId === '') return null;
  const byHand = (p.screenshots ?? []).filter((shot) => !(p.mode === 'element' && shot.kind === '+1' && shot.rect));
  return createHash('sha256').update(JSON.stringify([notesDir, p.requestId, p.comment, byHand])).digest('hex');
}

export class SentNotes {
  #root: string;
  #sent: Map<string, SentNote>;

  constructor(root: string) {
    this.#root = root;
    this.#sent = new Map();
    try {
      for (const [key, note] of Object.entries(JSON.parse(readState(root, 'sent')) as Record<string, SentNote>)) {
        if (typeof note?.file === 'string' && typeof note.serial === 'string') this.#sent.set(key, note);
      }
    } catch {
      // none yet, or damaged: then a note may be saved twice, but never lost
    }
  }

  find(key: string | null): SentNote | undefined {
    const note = key === null ? undefined : this.#sent.get(key);
    return note && existsSync(note.file) ? note : undefined; // deleted meanwhile: write it again
  }

  async remember(key: string | null, note: SentNote): Promise<void> {
    if (key === null) return;
    this.#sent.set(key, note);
    // A Map iterates in insertion order, so the first key is the oldest.
    if (this.#sent.size > MAX_REMEMBERED) this.#sent.delete(this.#sent.keys().next().value as string);
    // The note itself is saved; without this file only a restarted host has forgotten it.
    try {
      mkdirSync(stateDir(this.#root), { recursive: true, mode: 0o700 });
      await replaceFile(statePath(this.#root, 'sent'), JSON.stringify(Object.fromEntries(this.#sent)));
    } catch {
      // see above
    }
  }
}
