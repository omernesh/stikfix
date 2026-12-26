/**
 * poll.ts — live disk→UI sync for stikfix review UI.
 *
 * Polls GET /annotations (via SW relay) every ~4 s while the tab is visible.
 * Calls `onChange` only when the note set actually changed (stable signature
 * comparison), so re-renders never fire on a clean tick.
 */

import { SFX_LIST_ANNOTATIONS } from '../../lib/types.js';
import { getActiveScope } from './panel.js';

// ---------------------------------------------------------------------------
// Module state — fully reset in stopPinPolling()
// ---------------------------------------------------------------------------

let _intervalId: ReturnType<typeof setInterval> | null = null;
let _tabId: number | null = null;
let _onChange: (() => void) | null = null;
let _onProblem: ((problem: string | null) => void) | null = null;
let _lastSig: string | null = null;            // null = no baseline yet
let _lastScope: 'all' | undefined = undefined; // scope the baseline was taken at
let _visibilityListener: (() => void) | null = null;

// ---------------------------------------------------------------------------
// Signature helpers
// ---------------------------------------------------------------------------

interface PinSig {
  serial: string;
  status: string;
  text: string;
  reply?: string;
}

function sig(pins: PinSig[]): string {
  return [...pins]
    .sort((a, b) => a.serial.localeCompare(b.serial))
    .map(p => `${p.serial}|${p.status}|${p.text}|${p.reply ?? ''}`)
    .join('\n');
}

// ---------------------------------------------------------------------------
// Core poll tick (shared by interval + visibilitychange)
// ---------------------------------------------------------------------------

function _tick(): void {
  if (document.visibilityState !== 'visible') return;
  if (_tabId === null || _onChange === null) return;
  const tabId = _tabId;
  const onChange = _onChange;

  // Match the scope the user is viewing: when the notes panel is open in
  // "All pages" mode, poll project-wide so a change to a note on another page
  // still triggers a refresh. Otherwise poll the current page only.
  const scope = getActiveScope();
  const onProblem = _onProblem;

  // Removed or updated while the page was open: this script can't reach the extension any more.
  if (!chrome.runtime?.id) {
    onProblem?.('stikfix was removed or updated. Reload this page.');
    stopPinPolling();
    return;
  }

  chrome.runtime.sendMessage(
    { type: SFX_LIST_ANNOTATIONS, tabId, scope },
    (resp: unknown) => {
      // Guard: extension context gone or no response
      if (chrome.runtime.lastError) return;
      if (resp == null || typeof resp !== 'object' || _onProblem !== onProblem) return;
      if (!(resp as Record<string, unknown>).ok) {
        onProblem?.(String((resp as { error?: unknown }).error ?? 'The stikfix host did not answer.'));
        return;
      }
      onProblem?.(null);

      const r = resp as { ok: true; pins: PinSig[] };
      const pins: PinSig[] = Array.isArray(r.pins) ? r.pins : [];
      const current = sig(pins);

      if (_lastSig === null || scope !== _lastScope) {
        // First successful fetch, or the viewing scope just changed (panel
        // All-pages toggled) — re-establish the baseline, do NOT call onChange.
        // The panel already refreshed itself on toggle; a scope switch is not a
        // disk change and must not trigger a pin re-render flash.
        _lastSig = current;
        _lastScope = scope;
        return;
      }

      if (current !== _lastSig) {
        _lastSig = current;
        onChange();
      }
    }
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Begin polling for changes on the current page's notes.
 * Idempotent — calling again stops any prior poll and restarts cleanly.
 */
export function startPinPolling(
  tabId: number,
  onChange: () => void,
  /** Called after every poll: why the notes can't be read, or null. */
  onProblem: (problem: string | null) => void,
  intervalMs = 4000
): void {
  stopPinPolling(); // idempotent: clear any prior state first

  _tabId = tabId;
  _onChange = onChange;
  _onProblem = onProblem;
  _lastSig = null;  // reset baseline — first successful tick sets it
  _lastScope = undefined;

  _intervalId = setInterval(_tick, intervalMs);

  // Immediately run a tick when the tab becomes visible again.
  const onVisibility = () => {
    if (document.visibilityState === 'visible') _tick();
  };
  _visibilityListener = onVisibility;
  document.addEventListener('visibilitychange', onVisibility);
}

/**
 * The notes that are on the page now. A change before the first poll is then seen by it, such as
 * a teammate's note that git fetched right after review mode started.
 */
export function setPollBaseline(pins: PinSig[]): void {
  if (_lastSig === null) _lastSig = sig(pins);
}

/**
 * Stop polling and remove all listeners. Idempotent.
 */
export function stopPinPolling(): void {
  if (_intervalId !== null) {
    clearInterval(_intervalId);
    _intervalId = null;
  }
  if (_visibilityListener !== null) {
    document.removeEventListener('visibilitychange', _visibilityListener);
    _visibilityListener = null;
  }
  _tabId = null;
  _onChange = null;
  _onProblem = null;
  _lastSig = null;
  _lastScope = undefined;
}
