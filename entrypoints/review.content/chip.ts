/**
 * stikfix connection chip — shadow-root UI
 *
 * Responsibilities:
 *  - Query SFX_GET_ROUTE on mount; render routed label or one-time dropdown
 *  - Draggable via pointer events + viewport-clamped (EXT-11)
 *  - "Choose folder" while the site has none: SFX_PICK_FOLDER → routed label
 *  - Exit (×): unmounts UI + sends SFX_EXIT_REVIEW to SW
 *
 * Security invariants:
 *  - NEVER fetches 127.0.0.1 / localhost directly — ALL HTTP goes through
 *    chrome.runtime.sendMessage to the SW relay (EXT-05 / T-03-04)
 *  - DOM built with createElement/textContent only — no innerHTML with
 *    external strings (XSS surface — Pattern 9)
 *  - sfx-* / stikfix namespace (clean-room gate)
 */

import { SFX_MSG, SFX_SET_ROUTE, SFX_GET_TAB_ID, SFX_LIST_RECENT, SFX_START_HOST } from '../../lib/types.js';
import type { ConnectState } from '../../lib/connect-help.js';
import type { HostEntry, RecentProject, MsgListRecentResponse } from '../../lib/types.js';
import { basenameOf } from '../../lib/path-utils.js';
import { enterPickMode, exitPickMode, pickedByKeyboard } from './picker.js';
import { say } from './focus.js';
import { setNoFolder } from './hint.js';
import { refreshPanel } from './panel.js';
import { sfxPrefs } from '../../lib/storage.js';

// ---------------------------------------------------------------------------
// Types (local to this module)
// ---------------------------------------------------------------------------

interface RouteOkResponse {
  ok: true;
  host: HostEntry;
  mapped?: boolean;
}

interface RouteErrResponse {
  ok: false;
  error: string;
  /** WR-03: structured discriminator for the unmapped state */
  reason?: 'unmapped';
  origin?: string;
}

type RouteResponse = RouteOkResponse | RouteErrResponse;

/** SW response for SFX_PICK_FOLDER (background.handlePickFolder). */
type PickFolderResponse =
  | { ok: true; folder: string }
  | { ok: false; error: string; cancelled?: boolean };

interface SetRouteOkResponse {
  ok: true;
  host: HostEntry;
}

interface SetRouteErrResponse {
  ok: false;
  error: string;
}

type SetRouteResponse = SetRouteOkResponse | SetRouteErrResponse;

// Sentinel value for the "Browse folder…" dropdown option.
// Cannot collide with a real host name (leading/trailing __ are forbidden by
// the host registration logic in background.ts).
const SFX_BROWSE_FOLDER = '__sfx_browse_folder__';


// ---------------------------------------------------------------------------
// Teardown registry — chip.ts exposes teardownChip(container) so index.ts
// can call it from onRemove without coupling to DOM internals.
// ---------------------------------------------------------------------------

const teardownMap = new WeakMap<HTMLElement, () => void>();

// refreshMap — chip.ts exposes refreshChipRoute(container) so index.ts can
// re-resolve the route (e.g. after a card Send established a folder mapping).
const refreshMap = new WeakMap<HTMLElement, () => void>();

// ---------------------------------------------------------------------------
// mountChip — entry point called from index.ts onMount
// ---------------------------------------------------------------------------

/**
 * Mount the connection chip inside the shadow-root container.
 * All DOM is built via createElement/textContent — no innerHTML.
 *
 * @param container      The shadow-root mounting point provided by createShadowRootUi
 * @param unmountFn      Callback to fully remove the shadow-root UI (Exit button)
 * @param onPickerClick  Optional callback invoked when the user clicks a page element
 *                       in pick mode (wired by index.ts in Plan 03; default: no-op).
 *                       Receives the clicked element AND a `reArm` callback that
 *                       re-enters pick mode — the element card calls it after a
 *                       successful Send for sticky-picker UX.
 */
export function mountChip(
  container: HTMLElement,
  unmountFn: () => void,
  onPickerClick?: (el: Element, reArm: () => void) => void,
  onTogglePanel?: () => void
): void {
  // WR-03: feedbackTimer scoped per-instance (not module-level) so re-injection
  // cannot cancel a detached chip's auto-dismiss timer.
  let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  /** Show inline feedback on this chip's feedback span. Auto-hides after 1.5s on success. */
  function showFeedback(feedbackEl: HTMLSpanElement, msg: string, isError: boolean): void {
    if (feedbackTimer !== null) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    feedbackEl.textContent = msg;
    say(msg, isError);
    feedbackEl.className = isError
      ? 'sfx-chip-feedback sfx-feedback-error'
      : 'sfx-chip-feedback';
    feedbackEl.style.display = '';
    if (!isError) {
      feedbackTimer = setTimeout(() => {
        feedbackEl.style.display = 'none';
        feedbackEl.textContent = '';
        feedbackTimer = null;
      }, 1500);
    }
  }

  // Build the outer chip div
  const chip = document.createElement('div');
  chip.id = 'sfx-chip';
  container.appendChild(chip);

  // Drag grip — "||" affordance signalling the chip can be grabbed and dragged
  // across the screen (EXT-11). Purely visual: makeDraggable(chip) already drags
  // from any non-interactive part of the chip; the grip just makes it discoverable.
  const grip = document.createElement('span');
  grip.className = 'sfx-chip-grip';
  grip.textContent = '||';
  grip.setAttribute('aria-hidden', 'true');
  grip.title = 'Drag to move';
  chip.appendChild(grip);

  // Status dot
  const dot = document.createElement('span');
  dot.className = 'sfx-status-dot';
  chip.appendChild(dot);

  // Label placeholder (will be replaced after route resolves)
  const label = document.createElement('span');
  label.className = 'sfx-chip-label';
  label.textContent = 'stikfix…';
  chip.appendChild(label);

  // Feedback span (inline confirm / error — initially hidden)
  const feedback = document.createElement('span');
  feedback.className = 'sfx-chip-feedback';
  feedback.style.display = 'none';
  chip.appendChild(feedback);

  // Shown only while the site has no folder, or while it is being changed.
  const folderBtn = document.createElement('button');
  folderBtn.className = 'sfx-chip-btn sfx-btn-folder';
  folderBtn.textContent = 'Choose folder';
  folderBtn.title = "Choose the project folder for this site's notes";
  folderBtn.hidden = true;
  chip.appendChild(folderBtn);

  // Picker button — 🎯 element pick mode toggle (ELEM-01 / UI-SPEC §1)
  const pickerBtn = document.createElement('button');
  pickerBtn.className = 'sfx-chip-btn sfx-picker-btn';
  pickerBtn.textContent = '🎯';
  pickerBtn.title = 'Pick an element of the page to write a note about';
  pickerBtn.setAttribute('aria-label', 'Pick an element');
  pickerBtn.setAttribute('aria-pressed', 'false');
  chip.appendChild(pickerBtn);

  // Notes panel toggle button (Phase C)
  const panelBtn = document.createElement('button');
  panelBtn.className = 'sfx-chip-btn sfx-panel-btn';
  panelBtn.textContent = '📋';
  panelBtn.title = 'Show or hide the list of notes';
  panelBtn.setAttribute('aria-label', 'List of notes');
  panelBtn.setAttribute('aria-pressed', 'false');
  panelBtn.addEventListener('click', () => {
    onTogglePanel?.();
  });
  chip.appendChild(panelBtn);

  // Track picker active state
  let pickerActive = false;

  /** Reset picker button to resting state (aria + visual). */
  function deactivatePicker(): void {
    pickerActive = false;
    pickerBtn.setAttribute('aria-pressed', 'false');
    pickerBtn.setAttribute('aria-label', 'Pick an element');
    pickerBtn.classList.remove('sfx-active');
  }

  /** Activate picker button (aria + visual). */
  function activatePicker(): void {
    pickerActive = true;
    pickerBtn.setAttribute('aria-pressed', 'true');
    pickerBtn.setAttribute('aria-label', 'Cancel element pick (Esc)');
    pickerBtn.classList.add('sfx-active');
  }

  /** Enter pick mode with the standard callbacks. Reusable so the element card
   *  can re-arm it after a successful Send / Discard (sticky-picker UX).
   *
   *  Reads the showHints pref first (default ON when missing), then enters pick
   *  mode in the .then. The async read does not break re-arm: activatePicker()
   *  runs synchronously so the button reflects active state immediately, and
   *  enterPickMode is idempotent (exits first if already active). */
  function startPick(keyboard = pickedByKeyboard()): void {
    activatePicker();
    sfxPrefs
      .getValue()
      .then(prefs => ({ showHints: prefs.showHints !== false, keyboard }))
      .catch(() => ({ showHints: true, keyboard })) // default ON if the read fails
      .then(opts => {
        enterPickMode(
          container,
          // onElementClick: pick mode already exited inside picker.ts on confirm;
          // reset button visual + invoke injected onPickerClick callback (Plan 03).
          // The 2nd arg re-enters pick mode — the element card calls it after Send/Discard.
          (el: Element) => {
            deactivatePicker();
            onPickerClick?.(el, () => startPick());
          },
          // onEsc: reset button visual + return focus to picker button (UI-SPEC §Focus)
          () => {
            deactivatePicker();
            pickerBtn.focus();
          },
          opts
        );
      });
  }

  pickerBtn.addEventListener('click', (e) => {
    if (pickerActive) {
      // Toggle off — cancel pick mode
      deactivatePicker();
      exitPickMode();
    } else {
      startPick(e.detail === 0); // 0: pressed with a key
    }
  });

  // Exit button
  const exitBtn = document.createElement('button');
  exitBtn.className = 'sfx-chip-btn sfx-btn-exit';
  exitBtn.textContent = '×';
  exitBtn.title = 'Close stikfix on this page. Your notes stay.';
  exitBtn.setAttribute('aria-label', 'Exit Review Mode');
  chip.appendChild(exitBtn);

  // Make the chip draggable AFTER all structural children are appended so
  // getBoundingClientRect() reflects real content dimensions (CR-03).
  makeDraggable(chip);

  // ---------------------------------------------------------------------------
  // Resolve route on mount
  // ---------------------------------------------------------------------------

  // Get current tab id (content script can ask the SW via an empty message,
  // but chrome.runtime.sendMessage in a content script returns the sender's
  // tabId in the response via the SW). We use a dedicated helper.
  // resolveAndRender — re-runnable route resolution. Called once on mount and
  // again via refreshChipRoute(container) after a folder mapping is established
  // (e.g. a card Send picked a folder). A fresh GET_ROUTE returns the mapped
  // host (background.handleGetRoute is folder-aware), so the chip swaps from the
  // dropdown/needs-folder state to the "→ name · <folder>" routed label.
  function resolveAndRender(): void {
    getTabId().then(tabId => {
      const origin = window.location.origin;

      chrome.runtime.sendMessage({
        type: SFX_MSG.GET_ROUTE,
        tabId,
        origin,
      }, (resp: RouteResponse | undefined) => {
        // WR-02: guard resp against undefined (SW handler returned without sendResponse)
        if (chrome.runtime.lastError || !resp) {
          label.textContent = 'SW error';
          dot.classList.add('sfx-dot-error');
          return;
        }

        if (resp.ok) {
          // Mapped — show routed label + wire D-09 re-map affordance
          renderRoutedLabel(label, dot, resp.host, chip, feedback, folderBtn, tabId, origin, showFeedback, resolveAndRender);
        } else if (resp.reason === 'unmapped') {
          // Step 4 — one-time dropdown (EXT-07/EXT-08)
          renderDropdown(chip, label, dot, feedback, folderBtn, tabId, origin, showFeedback, resolveAndRender);
        } else {
          label.textContent = resp.error ?? 'Route error';
          dot.classList.add('sfx-dot-error');
        }
      });
    }).catch(() => {
      label.textContent = 'Tab error';
      dot.classList.add('sfx-dot-error');
    });
  }

  resolveAndRender();
  refreshMap.set(container, resolveAndRender);

  // ---------------------------------------------------------------------------
  // Exit button handler
  // ---------------------------------------------------------------------------

  exitBtn.addEventListener('click', () => {
    // Tell SW to clear reviewMode pref — best effort
    getTabId().then(tabId => {
      chrome.runtime.sendMessage({ type: SFX_MSG.EXIT_REVIEW, tabId }, () => {
        // Ignore lastError — we're unmounting regardless
        void chrome.runtime.lastError;
      });
      unmountFn();
    }).catch(() => {
      unmountFn(); // unmount even if tabId lookup fails
    });
  });

  // ---------------------------------------------------------------------------
  // Register teardown (for external teardownChip() call)
  // ---------------------------------------------------------------------------

  teardownMap.set(container, () => {
    // Also exit pick mode if active so it never outlives the UI
    exitPickMode();
    // Drop the refresh closure so a torn-down chip cannot be re-rendered
    refreshMap.delete(container);
    // Remove chip from container — shadow root cleanup
    if (chip.parentElement) {
      chip.parentElement.removeChild(chip);
    }
  });
}

// ---------------------------------------------------------------------------
// refreshChipRoute — called from index.ts after a card Send that may have
// established a folder mapping. Re-resolves the route so the chip self-updates
// from the dropdown/needs-folder state to the "→ name · <folder>" label.
// No-op if the chip was torn down (closure removed from refreshMap).
// ---------------------------------------------------------------------------

export function refreshChipRoute(container: HTMLElement): void {
  const fn = refreshMap.get(container);
  if (fn) fn();
}

/** Red dot while the notes can't be read, with the reason as its tooltip; null when all is well. */
export function setChipProblem(container: HTMLElement, problem: string | null): void {
  const dot = container.querySelector<HTMLElement>('.sfx-status-dot');
  if (!dot) return;
  dot.classList.toggle('sfx-dot-offline', problem !== null);
  dot.title = problem ?? '';
}

// ---------------------------------------------------------------------------
// teardownChip — called from index.ts onRemove
// ---------------------------------------------------------------------------

export function teardownChip(container: HTMLElement): void {
  const fn = teardownMap.get(container);
  if (fn) fn();
}

// ---------------------------------------------------------------------------
// Render helpers
// ---------------------------------------------------------------------------

/**
 * Render the "→ name · notesDir" label for a mapped host.
 *
 * D-09 re-map affordance: sets label.onclick = () => renderDropdown(...)
 * using .onclick assignment (NOT addEventListener) to prevent listener
 * stacking on re-renders (Shared Pattern 4 / UI-SPEC §4).
 */
function renderRoutedLabel(
  label: HTMLSpanElement,
  dot: HTMLSpanElement,
  host: HostEntry,
  chip: HTMLDivElement,
  feedback: HTMLSpanElement,
  folderBtn: HTMLButtonElement,
  tabId: number,
  origin: string,
  showFeedbackFn: (el: HTMLSpanElement, msg: string, isError: boolean) => void,
  onRouteMaybeChanged?: () => void
): void {
  // Remove any leftover one-time dropdown. resolveAndRender() (the refresh path
  // after a folder pick) lands here without going through renderDropdown's change
  // handler, so the <select> injected while unmapped would otherwise persist —
  // the chip would show the routed label AND the stale "select project" dropdown,
  // reading to the user as "nothing changed after I picked a folder."
  const staleSelect = chip.querySelector('.sfx-chip-dropdown');
  if (staleSelect) staleSelect.remove();
  folderBtn.hidden = true;

  // textContent only — no innerHTML (Pattern 9)
  // Only the name fits; the path is in the tooltip.
  label.textContent = host.displayName ?? host.name;
  dot.classList.remove('sfx-dot-error', 'sfx-dot-idle');
  if (setNoFolder(false)) refreshPanel();

  // D-09: .onclick = assignment (idempotent — prevents stacking on re-renders)
  // Pass host.name so the dropdown pre-selects the current host (Feature 5b).
  label.onclick = () => {
    renderDropdown(chip, label, dot, feedback, folderBtn, tabId, origin, showFeedbackFn, onRouteMaybeChanged, host.name);
  };
  // UI-SPEC §4: cursor + tooltip signal clickability
  label.style.cursor = 'pointer';
  label.title = `Notes go to ${host.notesDir}\nClick to change the project.`;
  label.classList.add('sfx-label-routed');
  label.setAttribute('role', 'button');
  label.tabIndex = 0;
  label.setAttribute('aria-label', `Notes go to ${label.textContent}. Change the project.`);
  label.onkeydown = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    label.click();
    chip.querySelector<HTMLElement>('.sfx-chip-dropdown')?.focus();
  };
}

/**
 * Render the one-time host selection dropdown when the origin is unmapped.
 * After selection: persists via SFX_SET_ROUTE, then swaps to the label view.
 * The origin is never re-asked after this (EXT-07/EXT-08).
 *
 * @param currentHostName  Optional: host name to pre-select (D-09 re-map flow).
 */
function renderDropdown(
  chip: HTMLDivElement,
  label: HTMLSpanElement,
  dot: HTMLSpanElement,
  feedback: HTMLSpanElement,
  folderBtn: HTMLButtonElement,
  tabId: number,
  origin: string,
  showFeedbackFn: (el: HTMLSpanElement, msg: string, isError: boolean) => void,
  onRouteMaybeChanged?: () => void,
  currentHostName?: string
): void {
  // Update label to explain what's needed: "Choose folder" opens the OS folder dialog, and
  // the dropdown routes to a known project. The first note's Send asks for a folder as well.
  const title = currentHostName ? 'Change folder' : 'No folder yet';
  label.textContent = title;
  label.classList.remove('sfx-label-routed');
  label.onclick = null;
  label.onkeydown = null;
  for (const attribute of ['role', 'tabindex', 'aria-label']) label.removeAttribute(attribute);
  label.style.cursor = '';
  label.title = '';
  if (!currentHostName) {
    dot.classList.add('sfx-dot-idle');
    if (setNoFolder(true)) refreshPanel();
  }

  // A second click on the label, or a new address in a web app, renders this again.
  chip.querySelector('.sfx-chip-dropdown')?.remove();

  // Create the select dropdown
  const select = document.createElement('select');
  select.className = 'sfx-chip-dropdown';
  select.setAttribute('aria-label', 'Project for this site');

  // "Browse folder…" option — sits at the top of the opened list so the user
  // can map the origin to any folder on disk without needing a host entry.
  // The sentinel value cannot collide with a real host name (see SFX_BROWSE_FOLDER).
  const browseOpt = document.createElement('option');
  browseOpt.value = SFX_BROWSE_FOLDER;
  browseOpt.textContent = '📁 Browse folder…'; // textContent, not innerHTML (Pattern 9)
  select.appendChild(browseOpt);

  // Default placeholder — selected so the chip shows "or pick a project" at
  // rest while "Browse folder…" is still the first item in the opened list.
  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = 'or pick a project';
  defaultOpt.selected = true;
  select.appendChild(defaultOpt);

  // Insert the select immediately; populate after the SW responds.
  folderBtn.after(select);

  // Track stopped recent projects by their sentinel value so the change handler
  // can look up the root to pass to SFX_START_HOST.
  const recentByValue = new Map<string, RecentProject>();

  // Ask the SW (the owner of the registry) which projects are running and paired. Stopped
  // ones come from the recent projects below — the content script never reads chrome.storage directly (the SW owns
  // all state, and the raw storage key may differ from WXT's typed wrapper).
  chrome.runtime.sendMessage(
    { type: SFX_MSG.REFRESH_HOSTS },
    (refreshResp: { ok: boolean; connect?: ConnectState } | undefined) => {
      if (chrome.runtime.lastError || !refreshResp?.ok) {
        const errOpt = document.createElement('option');
        errOpt.value = '';
        errOpt.textContent = 'No hosts found — start one first';
        select.appendChild(errOpt);
        return;
      }

      const liveNames = new Set(refreshResp.connect?.connected ?? []);

      for (const name of liveNames) {
        const opt = document.createElement('option');
        opt.value = name; // safe — host name is controlled by our app
        opt.textContent = name; // textContent, not innerHTML
        select.appendChild(opt);
      }
      const failed = refreshResp.connect?.failed;
      if (failed || liveNames.size === 0) {
        const noteOpt = document.createElement('option');
        noteOpt.disabled = true;
        noteOpt.textContent = failed
          ? `${failed.name}  (running, but could not be paired)`
          : 'No project is running';
        select.appendChild(noteOpt);
      }

      // ── Feature 4: recent (stopped) projects ─────────────────────────────
      // Ask the SW for the recent project list after we know which are live.
      chrome.runtime.sendMessage(
        { type: SFX_LIST_RECENT },
        (recentResp: MsgListRecentResponse | undefined) => {
          if (chrome.runtime.lastError) {
            console.debug('[stikfix] chip: SFX_LIST_RECENT failed:', chrome.runtime.lastError.message);
            return;
          }
          if (!recentResp?.ok) {
            console.debug('[stikfix] chip: SFX_LIST_RECENT not ok:', recentResp);
            return;
          }

          // Dedupe: only add projects NOT already in liveNames.
          const stopped = (recentResp.recent ?? []).filter(
            r => r.root && !liveNames.has(r.name)
          );
          if (stopped.length === 0) {
            // 5b: restore pre-selected value if we have one.
            // NOTE: sentinel options (__sfx_recent__:<root>) are intentionally NOT
            // pre-selected here — currentHostName is a host name, never a sentinel value.
            if (currentHostName && select.querySelector(`option[value="${CSS.escape(currentHostName)}"]`)) {
              select.value = currentHostName;
            }
            return;
          }

          const group = document.createElement('optgroup');
          group.label = 'Recent';
          for (const proj of stopped) {
            const sentinelValue = `__sfx_recent__:${proj.root!}`;
            recentByValue.set(sentinelValue, proj);
            const opt = document.createElement('option');
            opt.value = sentinelValue;
            opt.textContent = `${proj.name}  (start)`; // textContent only (Pattern 9)
            group.appendChild(opt);
          }
          select.appendChild(group);

          // 5b: restore pre-selected value now that all options are present.
          // NOTE: sentinel options (__sfx_recent__:<root>) are intentionally NOT
          // pre-selected here — currentHostName is a host name, never a sentinel value.
          if (currentHostName && select.querySelector(`option[value="${CSS.escape(currentHostName)}"]`)) {
            select.value = currentHostName;
          }
        }
      );
    }
  );

  /** Open the OS folder dialog and send this site's notes to the chosen folder. */
  function pickFolder(): void {
    try {
      chrome.runtime.sendMessage(
        { type: SFX_MSG.PICK_FOLDER, tabId },
        (pick: PickFolderResponse | undefined) => {
          if (chrome.runtime.lastError || !pick) {
            // REL-01: never silent — surface the dialog/SW failure
            showFeedbackFn(feedback, 'No folder chosen.', true);
            return;
          }
          if (pick.ok) {
            // Folder chosen — confirm, remove dropdown, and immediately render
            // the routed label so the chip shows the project name (Feature 5a).
            showFeedbackFn(feedback, `Saving notes to ${pick.folder}`, false);
            if (select.parentElement) select.parentElement.removeChild(select);
            // Derive a display name from the chosen folder path (last segment).
            const projName = basenameOf(pick.folder) || pick.folder;
            renderRoutedLabel(
              label, dot,
              { name: projName, port: 0, origins: [], notesDir: pick.folder, token: null },
              chip, feedback, folderBtn, tabId, origin, showFeedbackFn, onRouteMaybeChanged
            );
            onRouteMaybeChanged?.();
          } else if (pick.cancelled) {
            // User cancelled the OS dialog — say so (REL-01).
            showFeedbackFn(feedback, 'No folder chosen.', true);
          } else {
            // Real host/native error (REL-01).
            showFeedbackFn(feedback, pick.error || 'Folder picker failed.', true);
          }
        }
      );
    } catch (e) {
      showFeedbackFn(feedback, 'Extension error: ' + (e instanceof Error ? e.message : String(e)), true);
    }
  }

  // Handle selection
  select.addEventListener('change', () => {
    if (select.value === SFX_BROWSE_FOLDER) {
      // Reset to placeholder so the item can be re-triggered after cancellation
      select.value = '';
      pickFolder();
      return; // do NOT fall through to host-routing logic
    }
    // ─────────────────────────────────────────────────────────────────────────

    // ── Feature 4: recent (stopped) project sentinel ──────────────────────────
    if (select.value.startsWith('__sfx_recent__:')) {
      const sentinelValue = select.value;
      const proj = recentByValue.get(sentinelValue);
      if (!proj || !proj.root) return; // guard — should never be missing root

      const root = proj.root;
      label.textContent = 'Connecting…';
      select.disabled = true;

      try {
        chrome.runtime.sendMessage(
          { type: SFX_START_HOST, root },
          (startResp: { ok: boolean; name?: string; port?: number; error?: string } | undefined) => {
            if (chrome.runtime.lastError || !startResp) {
              showFeedbackFn(
                feedback,
                'SW error: ' + (chrome.runtime.lastError?.message ?? 'no response'),
                true
              );
              label.textContent = title;
              select.disabled = false;
              return;
            }
            if (!startResp.ok || !startResp.name) {
              showFeedbackFn(feedback, startResp.error ?? 'Failed to start host', true);
              label.textContent = title;
              select.disabled = false;
              return;
            }

            // Host started — now persist origin → hostName via SW
            const startedName = startResp.name;
            chrome.runtime.sendMessage(
              { type: SFX_SET_ROUTE, tabId, hostName: startedName },
              (routeResp: SetRouteResponse | undefined) => {
                if (chrome.runtime.lastError || !routeResp || !routeResp.ok) {
                  showFeedbackFn(
                    feedback,
                    `Set route failed: ${routeResp && !routeResp.ok ? routeResp.error : 'unknown'}`,
                    true
                  );
                  label.textContent = title;
                  select.disabled = false;
                  return;
                }

                // Remove dropdown and render routed label
                if (select.parentElement) select.parentElement.removeChild(select);
                renderRoutedLabel(
                  label, dot, routeResp.host,
                  chip, feedback, folderBtn, tabId, origin, showFeedbackFn, onRouteMaybeChanged
                );
              }
            );
          }
        );
      } catch (e) {
        showFeedbackFn(feedback, 'Extension error: ' + (e instanceof Error ? e.message : String(e)), true);
        label.textContent = title;
        select.disabled = false;
      }
      return; // do NOT fall through to live-host logic
    }
    // ─────────────────────────────────────────────────────────────────────────

    const hostName = select.value;
    if (!hostName) return;

    // Persist origin → hostName via SW (EXT-07/EXT-08)
    chrome.runtime.sendMessage(
      { type: SFX_SET_ROUTE, tabId, hostName },
      (resp: SetRouteResponse | undefined) => {
        // WR-02: guard resp against undefined
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          showFeedbackFn(feedback, `Set route failed: ${resp && !resp.ok ? resp.error : 'unknown'}`, true);
          return;
        }

        // Remove dropdown
        if (select.parentElement) {
          select.parentElement.removeChild(select);
        }

        // Render the mapped label + wire D-09 re-map affordance
        renderRoutedLabel(label, dot, resp.host, chip, feedback, folderBtn, tabId, origin, showFeedbackFn, onRouteMaybeChanged);
      }
    );
  });

  folderBtn.onclick = pickFolder; // assignment: this runs again on every re-render
  folderBtn.hidden = false;

  void origin; // consumed via closure (tabId/origin used in SET_ROUTE above)
}

// ---------------------------------------------------------------------------
// Drag + viewport clamp (Pattern 9 — EXT-11)
// ---------------------------------------------------------------------------

/**
 * Make an element draggable anywhere with pointer events.
 * Position is clamped to [0, innerWidth-offsetWidth] × [0, innerHeight-offsetHeight].
 * Position is ephemeral — not persisted (UI-SPEC).
 */
function makeDraggable(el: HTMLElement): void {
  let isDragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  // Initial position via CSS (top:16px right:16px set in styles.css)
  // We switch to left+top coordinates on first drag.
  el.style.position = 'fixed';

  el.addEventListener('pointerdown', (e: PointerEvent) => {
    // Only primary button (left click) starts drag
    if (e.button !== 0) return;

    // Yield to interactive controls: if the gesture starts on a button, the
    // project <select>, or an input, do NOT start a drag. Capturing the pointer
    // and calling preventDefault() here would suppress the control's native
    // action (a <select> would never open; buttons could be swallowed). Only
    // the chip's own chrome (dot/label/background) initiates a drag.
    const target = e.target as HTMLElement | null;
    // FIX 2: also yield to the routed label (D-09 re-map click) and the project
    // dropdown so their own click/change handlers are not suppressed by drag capture.
    if (target && target.closest('button, select, input, option, a, textarea, .sfx-label-routed, .sfx-chip-dropdown')) {
      return;
    }

    el.setPointerCapture(e.pointerId);
    isDragging = true;

    const rect = el.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    startX = e.clientX;
    startY = e.clientY;

    // Switch to left+top positioning (remove right which conflicts)
    el.style.right = 'auto';
    el.style.left = `${origLeft}px`;
    el.style.top = `${origTop}px`;

    e.preventDefault();
  });

  el.addEventListener('pointermove', (e: PointerEvent) => {
    if (!isDragging || !el.hasPointerCapture(e.pointerId)) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    // CR-03: recompute element dimensions at every move — chip width/height can
    // grow after label text and dropdown are injected into the chip post-mount.
    // Guard against 0 (not-yet-laid-out) by falling back to getBoundingClientRect.
    const w = el.offsetWidth || el.getBoundingClientRect().width || 0;
    const h = el.offsetHeight || el.getBoundingClientRect().height || 0;

    // Clamp to viewport boundaries (EXT-11)
    const newLeft = Math.max(
      0,
      Math.min(Math.max(0, window.innerWidth - w), origLeft + dx)
    );
    const newTop = Math.max(
      0,
      Math.min(Math.max(0, window.innerHeight - h), origTop + dy)
    );

    el.style.left = `${newLeft}px`;
    el.style.top = `${newTop}px`;
  });

  el.addEventListener('pointerup', (e: PointerEvent) => {
    if (!isDragging) return;
    isDragging = false;
    el.releasePointerCapture(e.pointerId);
  });

  el.addEventListener('pointercancel', (e: PointerEvent) => {
    if (!isDragging) return;
    isDragging = false;
    try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  });
}

// ---------------------------------------------------------------------------
// Tab ID helper
// ---------------------------------------------------------------------------

/**
 * Get the current tab's ID by sending SFX_GET_TAB_ID to the SW.
 * Content scripts cannot call chrome.tabs.getCurrent(); this is the standard
 * workaround — the SW reads sender.tab.id from the message and echoes it.
 *
 * Exported so index.ts can resolve the tabId once and share it with
 * mountFab / openCard without duplicating this implementation (04-02 / Task 3).
 */
export async function getTabId(): Promise<number> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: SFX_GET_TAB_ID }, (resp: unknown) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      const r = resp as { tabId?: number } | null;
      if (r && typeof r.tabId === 'number') {
        resolve(r.tabId);
      } else {
        reject(new Error('SW did not return tabId'));
      }
    });
  });
}
