/**
 * Error-toast mapper for stikfix.
 *
 * mapSendOutcome — pure, node:test-safe (no DOM/chrome at module level).
 *
 * INVARIANT: No top-level chrome / document / window access — all browser
 * API use is inside function bodies so mapSendOutcome imports cleanly
 * under node:test.
 *
 * D-01 / D-01a: single source of truth for Send toast strings.
 */

import { explainSyncError } from './git-error.js';
import { basenameOf, rootFromNotesDir } from './path-utils.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Discriminated union of all possible Send outcomes.
 *
 * - 'ok': annotation written successfully; carries the note's full path and number, and
 *   why git-sync is failing if the previous sync did not go through.
 * - 'channel-dead': chrome.runtime.lastError fired or no response from SW;
 *   carries the optional lastError message.
 * - 'relay-error': SW responded but resp.ok === false; carries the
 *   host-derived error string passed through from the SW.
 */
export type SendOutcome =
  | { kind: 'ok'; file: string; serial: string; syncError?: string }
  | { kind: 'channel-dead'; lastErrorMessage?: string }
  | { kind: 'relay-error'; error: string };

/**
 * Toast display descriptor returned by mapSendOutcome.
 * The content script calls showToast(container, spec.message, spec.isError, spec.details).
 */
export interface ToastSpec {
  message: string;
  isError: boolean;
  /** Shown only when the user opens "Details". */
  details?: string;
}

/** The folder that holds `notes/`, which is the project the agent works in. */
function projectOf(file: string): string {
  const notesDir = rootFromNotesDir(file);
  return basenameOf(basenameOf(notesDir) === 'notes' ? rootFromNotesDir(notesDir) : notesDir);
}

/** The first note in a folder also gets the next step: nothing else on the page says it. */
function savedMessage(file: string, serial: string): string {
  const project = projectOf(file);
  const saved = `Saved as note ${serial}${project ? ` in ${project}` : ''}.`;
  return Number(serial) === 1 ? `${saved} Now open your coding agent in that folder and say: read my notes.` : saved;
}

// ---------------------------------------------------------------------------
// mapSendOutcome — pure, node:test-safe
// ---------------------------------------------------------------------------

/**
 * Map a SendOutcome to its toast display spec.
 *
 * All string literals reproduce the EXACT strings from card.ts (D-01a).
 * Do NOT alter these strings without updating the verbatim assertions in
 * lib/test/error-toast.test.ts first.
 *
 * card.ts:413-415 / :849-851 (channel-dead):
 *   'Extension error: ' + (chrome.runtime.lastError?.message ?? 'no response')
 * card.ts:433 / :867 (relay-error):
 *   resp.error — passed straight through
 */
export function mapSendOutcome(o: SendOutcome): ToastSpec {
  switch (o.kind) {
    case 'ok':
      if (o.syncError) {
        const { text, details } = explainSyncError(o.syncError);
        return {
          message: `Note saved on this computer, but git sync is failing. ${text}`,
          isError: true,
          ...(details ? { details } : {}),
        };
      }
      return {
        message: savedMessage(o.file, o.serial),
        isError: false,
      };
    case 'channel-dead':
      // The extension was updated or reloaded under this page. Only a page reload helps.
      if (/context invalidated/i.test(o.lastErrorMessage ?? '')) {
        return {
          message: 'stikfix was updated. Copy your note, reload this page, and paste it into a new note.',
          isError: true,
        };
      }
      return {
        message: 'Extension error: ' + (o.lastErrorMessage ?? 'no response'),
        isError: true,
      };
    case 'relay-error':
      return {
        message: o.error,
        isError: true,
      };
  }
}
