/**
 * stikfix Notes Panel — Phase C (Review Loop v2)
 *
 * Exports: mountPanel, togglePanel, refreshPanel, teardownPanel, isPanelOpen
 *
 * Security invariants:
 *  - DOM via createElement/textContent only — no innerHTML with external strings (INVARIANT C)
 *  - Never fetches 127.0.0.1 directly — all HTTP via chrome.runtime.sendMessage SW relay
 *  - sfx-* namespace (clean-room gate)
 */

import './panel.css';
import { SFX_LIST_ANNOTATIONS, SFX_DELETE_ANNOTATION } from '../../lib/types.js';
import { isTestNote, TEST_NOTE_TEXT } from '../../lib/test-notes.js';
import { noteName } from '../../lib/note-name.js';
import { focusNext } from './focus.js';
import { noNotesText } from './hint.js';
import { openPinCard, scrollToPinBySerial } from './pin.js';

// PinDescriptor shape returned by the SW relay
interface PinDescriptor {
  serial: string;
  mode: 'free' | 'element';
  status: string;
  url: string;
  text: string;
  reply?: string;
  fixedIn?: string;
  screenshots: string[];
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
  note_position?: { x: number; y: number };
}

type FilterStatus = 'all' | 'unread' | 'flagged' | 'resolved' | 'read';

// Module-level state (reset on teardown)
let _container: HTMLElement | null = null;
let _tabId: number = 0;
let _toast: ((msg: string, isError: boolean) => void) | null = null;
let _panelEl: HTMLDivElement | null = null;
let _open = false;
let _scopeAll = false;
let _filter: FilterStatus = 'all';
let _searchText = '';
let _pins: PinDescriptor[] = [];

// DOM references (set on mount, cleared on teardown)
let _countEl: HTMLSpanElement | null = null;
let _listEl: HTMLDivElement | null = null;
let _testNotesEl: HTMLDivElement | null = null;
/** Serials of the test notes in that box. */
let _offered = new Set<string>();
let _searchInput: HTMLInputElement | null = null;
let _filterBtns: Map<FilterStatus, HTMLButtonElement> = new Map();
let _scopeToggle: HTMLInputElement | null = null;
let _scopeLabel: HTMLSpanElement | null = null;

export function mountPanel(
  container: HTMLElement,
  tabId: number,
  toast: (msg: string, isError: boolean) => void
): void {
  // Idempotent — never double-mount
  if (_panelEl) return;

  _container = container;
  _tabId = tabId;
  _toast = toast;

  // Outer panel card
  const panel = document.createElement('div');
  panel.className = 'sfx-panel';
  panel.setAttribute('aria-label', 'Notes');
  panel.setAttribute('role', 'dialog');
  panel.tabIndex = -1;
  // Not from the search field, where Esc clears the text first.
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !(e.target === _searchInput && _searchText)) togglePanel();
  });
  panel.style.display = 'none'; // hidden by default
  _panelEl = panel;

  // --- Header ---
  const header = document.createElement('div');
  header.className = 'sfx-panel-header';

  const titleRow = document.createElement('div');
  titleRow.className = 'sfx-panel-title-row';

  // Drag grip — "||" affordance signalling the panel can be grabbed by its
  // header and dragged across the screen. Visual only; the header itself is the
  // drag surface (makeDraggableByHandle below).
  const grip = document.createElement('span');
  grip.className = 'sfx-panel-grip';
  grip.textContent = '||';
  grip.setAttribute('aria-hidden', 'true');
  grip.title = 'Drag to move';

  const title = document.createElement('span');
  title.className = 'sfx-panel-title';
  title.textContent = 'Notes';

  const count = document.createElement('span');
  count.className = 'sfx-panel-count';
  count.textContent = '0';
  _countEl = count;

  const closeBtn = document.createElement('button');
  closeBtn.className = 'sfx-panel-close';
  closeBtn.setAttribute('aria-label', 'Close notes panel');
  closeBtn.title = 'Close the list';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => togglePanel());

  titleRow.appendChild(grip);
  titleRow.appendChild(title);
  titleRow.appendChild(count);
  titleRow.appendChild(closeBtn);
  header.appendChild(titleRow);

  // --- Scope toggle row ---
  const scopeRow = document.createElement('div');
  scopeRow.className = 'sfx-panel-scope-row';

  const scopeCheckbox = document.createElement('input');
  scopeCheckbox.type = 'checkbox';
  scopeCheckbox.id = 'sfx-panel-scope-all';
  scopeCheckbox.className = 'sfx-panel-scope-checkbox';
  scopeCheckbox.checked = false;
  _scopeToggle = scopeCheckbox;

  const scopeLabelEl = document.createElement('label');
  scopeLabelEl.htmlFor = 'sfx-panel-scope-all';
  scopeLabelEl.className = 'sfx-panel-scope-lbl';
  scopeLabelEl.textContent = 'All pages';
  _scopeLabel = scopeLabelEl;

  scopeCheckbox.addEventListener('change', () => {
    _scopeAll = scopeCheckbox.checked;
    fetchAndRender();
  });

  scopeRow.appendChild(scopeCheckbox);
  scopeRow.appendChild(scopeLabelEl);
  header.appendChild(scopeRow);

  // --- Filter chips row ---
  const filterRow = document.createElement('div');
  filterRow.className = 'sfx-panel-filter-row';
  _filterBtns = new Map();

  const filters: { key: FilterStatus; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'unread', label: 'Unread' },
    { key: 'flagged', label: 'Flagged' },
    { key: 'resolved', label: 'Resolved' },
    { key: 'read', label: 'Read' },
  ];

  for (const f of filters) {
    const btn = document.createElement('button');
    btn.className = 'sfx-panel-filter-btn';
    btn.setAttribute('data-filter', f.key);
    btn.setAttribute('aria-pressed', f.key === _filter ? 'true' : 'false');
    if (f.key === _filter) btn.classList.add('sfx-panel-filter-active');
    // text content will be set by updateFilterCounts()
    btn.textContent = f.label;
    btn.addEventListener('click', () => {
      _filter = f.key;
      updateFilterActive();
      renderList();
    });
    _filterBtns.set(f.key, btn);
    filterRow.appendChild(btn);
  }
  header.appendChild(filterRow);

  // --- Search input ---
  const searchWrap = document.createElement('div');
  searchWrap.className = 'sfx-panel-search-wrap';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'sfx-panel-search';
  searchInput.placeholder = 'Search notes…';
  searchInput.setAttribute('aria-label', 'Search notes');
  _searchInput = searchInput;

  searchInput.addEventListener('input', () => {
    _searchText = searchInput.value;
    renderList();
  });

  searchWrap.appendChild(searchInput);
  header.appendChild(searchWrap);

  // --- List body ---
  const listEl = document.createElement('div');
  listEl.className = 'sfx-panel-list';
  listEl.setAttribute('role', 'list');
  _listEl = listEl;

  const testNotesEl = document.createElement('div');
  testNotesEl.className = 'sfx-panel-test-notes';
  testNotesEl.hidden = true;
  _testNotesEl = testNotesEl;

  panel.appendChild(header);
  panel.appendChild(testNotesEl);
  panel.appendChild(listEl);
  container.appendChild(panel);

  // Make the panel draggable by its header (EXT-11). Position is ephemeral —
  // not persisted — matching the chip/FAB behaviour.
  makeDraggableByHandle(panel, header);
}

/**
 * Make `el` draggable by grabbing `handle`. Position is clamped to the viewport
 * and switches from the CSS top/right anchor to left/top on first drag.
 * Yields to interactive controls inside the handle (buttons, inputs, the search
 * field, filter chips) so their native clicks are never swallowed by drag capture.
 */
function makeDraggableByHandle(el: HTMLElement, handle: HTMLElement): void {
  handle.style.cursor = 'move';

  let isDragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  handle.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;

    // Only the header's own chrome initiates a drag — never its controls.
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, select, input, option, a, textarea, label')) {
      return;
    }

    handle.setPointerCapture(e.pointerId);
    isDragging = true;

    const rect = el.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    startX = e.clientX;
    startY = e.clientY;

    // Switch to left+top positioning (the CSS anchor uses top/right).
    el.style.right = 'auto';
    el.style.left = `${origLeft}px`;
    el.style.top = `${origTop}px`;

    e.preventDefault();
  });

  handle.addEventListener('pointermove', (e: PointerEvent) => {
    if (!isDragging || !handle.hasPointerCapture(e.pointerId)) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    const w = el.offsetWidth || el.getBoundingClientRect().width || 0;
    const h = el.offsetHeight || el.getBoundingClientRect().height || 0;

    const newLeft = Math.max(0, Math.min(Math.max(0, window.innerWidth - w), origLeft + dx));
    const newTop = Math.max(0, Math.min(Math.max(0, window.innerHeight - h), origTop + dy));

    el.style.left = `${newLeft}px`;
    el.style.top = `${newTop}px`;
  });

  const endDrag = (e: PointerEvent) => {
    if (!isDragging) return;
    isDragging = false;
    try { handle.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
}

export function togglePanel(): void {
  if (!_panelEl) return;
  if (_open) {
    _open = false;
    const hadFocus = _panelEl.contains((_panelEl.getRootNode() as ShadowRoot).activeElement);
    _panelEl.style.display = 'none';
    if (hadFocus) focusNext(_container?.querySelector<HTMLElement>('.sfx-panel-btn'));
  } else {
    _open = true;
    _panelEl.style.display = '';
    _panelEl.focus({ preventScroll: true });
    fetchAndRender();
    void offerTestNotes();
  }
}

export function refreshPanel(): void {
  if (!_open || !_panelEl) return;
  fetchAndRender();
}

export function teardownPanel(): void {
  if (_panelEl && _panelEl.parentElement) {
    _panelEl.parentElement.removeChild(_panelEl);
  }
  _panelEl = null;
  _container = null;
  _tabId = 0;
  _toast = null;
  _open = false;
  _scopeAll = false;
  _filter = 'all';
  _searchText = '';
  _pins = [];
  _countEl = null;
  _listEl = null;
  _testNotesEl = null;
  _offered = new Set();
  _searchInput = null;
  _filterBtns = new Map();
  _scopeToggle = null;
  _scopeLabel = null;
}

export function isPanelOpen(): boolean {
  return _open;
}

/**
 * The list scope the user is currently viewing: 'all' when the panel is open
 * AND the "All pages" toggle is on, otherwise undefined (current page only).
 * Used by the live poller so an All-pages view also live-updates on changes to
 * notes that live on other pages.
 */
export function getActiveScope(): 'all' | undefined {
  return _open && _scopeAll ? 'all' : undefined;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function fetchAndRender(): void {
  if (!_tabId) return;
  const scope = _scopeAll ? 'all' : undefined;

  try {
    chrome.runtime.sendMessage(
      { type: SFX_LIST_ANNOTATIONS, tabId: _tabId, scope, done: true },
      (resp: { ok: boolean; pins?: PinDescriptor[]; error?: string } | undefined) => {
        if (chrome.runtime.lastError || !resp) {
          const errMsg = chrome.runtime.lastError?.message ?? 'No response from SW';
          _toast?.(`Notes panel: ${errMsg}`, true);
          return;
        }
        if (!resp.ok) {
          _toast?.(`Notes panel: ${resp.error ?? 'Fetch failed'}`, true);
          return;
        }
        _pins = Array.isArray(resp.pins) ? resp.pins : [];
        updateFilterCounts();
        renderList();
      }
    );
  } catch (e: unknown) {
    _toast?.(`Notes panel: ${e instanceof Error ? e.message : String(e)}`, true);
  }
}

// ---------------------------------------------------------------------------
// Notes from the old toolbar button (#55): listed, deleted only when the user says so
// ---------------------------------------------------------------------------

/** Open test notes on all pages of the project. */
async function findTestNotes(): Promise<PinDescriptor[]> {
  const resp = (await chrome.runtime.sendMessage({ type: SFX_LIST_ANNOTATIONS, tabId: _tabId, scope: 'all' })) as
    | { ok: boolean; pins?: PinDescriptor[]; error?: string }
    | undefined;
  if (!resp?.ok) throw new Error(resp?.error ?? 'no answer');
  return (resp.pins ?? []).filter(isTestNote);
}

/** The list below: every note but the test notes that the box above it already shows. */
function listedPins(): PinDescriptor[] {
  return _pins.filter((p) => !(_offered.has(p.serial) && isTestNote(p)));
}

function setOffered(notes: PinDescriptor[]): void {
  _offered = new Set(notes.map((n) => n.serial));
  updateFilterCounts();
  renderList();
}

async function offerTestNotes(): Promise<void> {
  const box = _testNotesEl;
  if (!box) return;
  let notes: PinDescriptor[] = [];
  try {
    notes = await findTestNotes();
  } catch {
    // The list below says what is wrong.
  }
  box.replaceChildren();
  box.hidden = notes.length === 0;
  setOffered(notes);
  if (notes.length === 0) return;

  const count = notes.length === 1 ? '1 test note' : `${notes.length} test notes`;
  const text = document.createElement('p');
  text.textContent = `${count} saying "${TEST_NOTE_TEXT}". An old stikfix button saved ${notes.length === 1 ? 'it' : 'them'}, and your agent may try to work on ${notes.length === 1 ? 'it' : 'them'}.`;
  const list = document.createElement('ul');
  for (const note of notes) {
    const item = document.createElement('li');
    item.textContent = `#${note.serial}  ${note.url}`;
    list.appendChild(item);
  }
  const del = document.createElement('button');
  del.className = 'sfx-panel-filter-btn';
  del.textContent = `Delete ${count}…`;
  del.onclick = () => {
    const keep = document.createElement('button');
    keep.className = 'sfx-panel-filter-btn';
    keep.textContent = 'Keep';
    keep.onclick = () => void offerTestNotes();
    del.textContent = `Yes, delete ${count}`;
    del.after(keep);
    del.onclick = () => {
      del.disabled = keep.disabled = true;
      void deleteTestNotes(notes.map((n) => n.serial));
    };
  };
  box.append(text, list, del);
}

/** Delete the notes that were listed, as far as they are still test notes. */
async function deleteTestNotes(serials: string[]): Promise<void> {
  let deleted = 0;
  let error = '';
  try {
    for (const note of await findTestNotes()) {
      if (!serials.includes(note.serial)) continue;
      const resp = (await chrome.runtime.sendMessage({
        type: SFX_DELETE_ANNOTATION,
        tabId: _tabId,
        serial: note.serial,
      })) as { ok: boolean; error?: string } | undefined;
      if (resp?.ok) deleted++;
      else error = resp?.error ?? 'no answer';
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  if (error) _toast?.(`Not all test notes were deleted: ${error}`, true);
  else _toast?.(deleted === 1 ? '1 test note deleted' : `${deleted} test notes deleted`, false);
  if (_open) fetchAndRender();
  void offerTestNotes();
}

function filteredPins(): PinDescriptor[] {
  let result = listedPins();

  // Status filter. 'all' shows OPEN work only (status !== 'read'); the dedicated
  // 'read' chip shows archived notes; other chips match their status exactly.
  if (_filter === 'all') {
    result = result.filter(p => p.status !== 'read');
  } else if (_filter === 'read') {
    result = result.filter(p => p.status === 'read');
  } else {
    result = result.filter(p => p.status === _filter);
  }

  // Search filter (case-insensitive over text + reply)
  if (_searchText.trim()) {
    const q = _searchText.toLowerCase();
    result = result.filter(p =>
      p.text.toLowerCase().includes(q) ||
      (p.reply ?? '').toLowerCase().includes(q)
    );
  }

  return result;
}

function updateFilterCounts(): void {
  const pins = listedPins();
  const openCount = pins.filter(p => p.status !== 'read').length;
  const counts: Record<FilterStatus, number> = {
    all: openCount,
    unread: pins.filter(p => p.status === 'unread').length,
    flagged: pins.filter(p => p.status === 'flagged').length,
    resolved: pins.filter(p => p.status === 'resolved').length,
    read: pins.filter(p => p.status === 'read').length,
  };

  for (const [key, btn] of _filterBtns) {
    const label = key === 'all' ? 'All' : key.charAt(0).toUpperCase() + key.slice(1);
    btn.textContent = `${label} (${counts[key]})`;
  }

  if (_countEl) {
    _countEl.textContent = String(openCount);
  }
}

function updateFilterActive(): void {
  for (const [key, btn] of _filterBtns) {
    const active = key === _filter;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) {
      btn.classList.add('sfx-panel-filter-active');
    } else {
      btn.classList.remove('sfx-panel-filter-active');
    }
  }
}

function renderList(): void {
  if (!_listEl) return;

  // Clear existing rows
  while (_listEl.firstChild) {
    _listEl.removeChild(_listEl.firstChild);
  }

  const pins = listedPins();
  const visible = filteredPins();

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sfx-panel-empty';
    // 'all' now means active work (read notes excluded), so an all-archived
    // project would otherwise read as the misleading "No matches." — point the
    // user at the Read chip instead.
    const allArchived =
      _filter === 'all' && pins.length > 0 && pins.every(p => p.status === 'read');
    empty.textContent = allArchived
      ? 'All notes archived — see the Read filter.'
      : pins.length === 0
        ? _pins.length === 0
          ? noNotesText()
          : 'No other notes.'
        : 'No matches.';
    _listEl.appendChild(empty);
    return;
  }

  for (const pin of visible) {
    _listEl.appendChild(buildRow(pin));
  }
}

function buildRow(pin: PinDescriptor): HTMLElement {
  const item = document.createElement('div');
  item.setAttribute('role', 'listitem');
  const row = document.createElement('button');
  row.className = 'sfx-panel-row';
  row.dataset.serial = pin.serial;
  row.setAttribute('aria-label', noteName(pin));
  item.appendChild(row);

  // Status dot
  const dot = document.createElement('span');
  dot.className = `sfx-panel-dot sfx-panel-dot-${pin.status}`;
  dot.setAttribute('title', pin.status);
  row.appendChild(dot);

  // Body column
  const body = document.createElement('div');
  body.className = 'sfx-panel-row-body';

  // Top line: serial + mode glyph + first line of text
  const topLine = document.createElement('div');
  topLine.className = 'sfx-panel-row-top';

  const serialEl = document.createElement('span');
  serialEl.className = 'sfx-panel-serial';
  serialEl.textContent = `#${pin.serial}`;
  topLine.appendChild(serialEl);

  const modeEl = document.createElement('span');
  modeEl.className = 'sfx-panel-mode';
  modeEl.textContent = pin.mode === 'element' ? '📌' : '🗒';
  topLine.appendChild(modeEl);

  const textEl = document.createElement('span');
  textEl.className = 'sfx-panel-text';
  const firstLine = pin.text.split('\n')[0] ?? pin.text;
  textEl.textContent = firstLine;
  topLine.appendChild(textEl);

  body.appendChild(topLine);

  // Reply line (for flagged/resolved)
  if ((pin.status === 'resolved' || pin.status === 'flagged') && pin.reply) {
    const replyEl = document.createElement('div');
    replyEl.className = 'sfx-panel-reply';
    const prefix = pin.status === 'resolved' ? '✓ ' : '⚠ ';
    replyEl.textContent = prefix + pin.reply;
    body.appendChild(replyEl);
  }

  // All-pages mode: show page path
  if (_scopeAll) {
    try {
      const noteUrl = new URL(pin.url);
      const pathEl = document.createElement('div');
      pathEl.className = 'sfx-panel-path';
      pathEl.textContent = noteUrl.hostname + noteUrl.pathname;
      row.setAttribute('aria-label', `${noteName(pin)}. On ${pathEl.textContent}`);
      body.appendChild(pathEl);
    } catch {
      // malformed URL — skip path display
    }
  }

  row.appendChild(body);

  // Click/keyboard handler
  const handleActivate = () => {
    // Parse the note's URL. pin.url comes from a note file on disk (which may be
    // shared via a repo / written by another contributor), so it is untrusted:
    // only http(s) destinations may ever reach window.location (a javascript:/data:
    // url would otherwise execute in the page origin — security review W1).
    let noteUrl: URL | null = null;
    try {
      noteUrl = new URL(pin.url);
    } catch {
      noteUrl = null;
    }

    const onCurrentPage =
      noteUrl === null || // malformed → assume current page (best effort)
      (noteUrl.pathname === window.location.pathname &&
        noteUrl.hostname === window.location.hostname);

    if (onCurrentPage) {
      // Archived (read) notes have no pin on the page (mountPins never fetches
      // done notes), so scroll-to-pin would silently no-op. Keep the panel open
      // and tell the user where the note lives instead (REL-01: no silent no-op).
      if (pin.status === 'read') {
        _toast?.(`Note #${pin.serial} is archived — no pin on this page`, false);
        return;
      }
      // Close the list, show where the note belongs, and open it.
      togglePanel();
      scrollToPinBySerial(pin.serial);
      if (_container && _toast) openPinCard(_container, _tabId, pin, _toast);
    } else if (noteUrl !== null && (noteUrl.protocol === 'http:' || noteUrl.protocol === 'https:')) {
      // Navigate to the note's page (All-pages mode only) — http(s) only.
      window.location.href = noteUrl.href;
    } else {
      _toast?.('Cannot open note — unsafe URL', true);
    }
  };

  row.addEventListener('click', handleActivate);

  return item;
}
