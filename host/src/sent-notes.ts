/**
 * Remembers recently written notes by request id, so sending the same note again
 * — the reply was lost, the user pressed Send again — returns the first result
 * instead of writing a second file.
 *
 * In memory only: a host restarted between the two attempts cannot tell.
 */

import { createHash } from 'node:crypto';
import type { AnnotationPayload } from './types.js';

export interface SentNote {
  file: string;
  serial: string;
}

const MAX_REMEMBERED = 200;
const sent = new Map<string, SentNote>();

/**
 * Identity of one send. It includes the content: text or a screenshot added or
 * replaced between two attempts must be written, never dropped as "already sent".
 */
export function sendKey(notesDir: string, p: AnnotationPayload): string | null {
  if (typeof p.requestId !== 'string' || p.requestId === '') return null;
  const shots = createHash('sha256').update(JSON.stringify(p.screenshots ?? [])).digest('hex');
  return JSON.stringify([notesDir, p.requestId, p.comment, shots]);
}

export function findSent(key: string | null): SentNote | undefined {
  return key === null ? undefined : sent.get(key);
}

export function rememberSent(key: string | null, note: SentNote): void {
  if (key === null) return;
  sent.set(key, note);
  // A Map iterates in insertion order, so the first key is the oldest.
  if (sent.size > MAX_REMEMBERED) sent.delete(sent.keys().next().value as string);
}
