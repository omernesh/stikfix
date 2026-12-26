/**
 * stikfix popup — vanilla DOM, no framework (D-07)
 *
 * Responsibilities:
 *   - Refresh button / popup-open → SFX_REFRESH_HOSTS (SW discovers running
 *     hosts AND silently auto-connects them: fetches each token via native
 *     messaging). No manual per-host token entry — that UI was removed as
 *     confusing; auto-connect + the Recent Projects list cover connecting.
 *   - Render the Recent Projects quick-connect list (click to launch/attach)
 *   - Query active tab → send SFX_GET_ROUTE → render routing line
 *   - Review Mode toggle:
 *       CRITICAL: chrome.permissions.request MUST be the FIRST awaited call
 *       in the click handler (Pattern 3 / Pitfall 3 — no storage/tabs await
 *       before it or Chrome silently rejects the permission dialog).
 *
 * This file MUST NOT fetch 127.0.0.1/localhost — all HTTP is the SW's job.
 */

import { SFX_MSG, SFX_GET_GIT_STATUS, SFX_LIST_RECENT, SFX_START_HOST, isLaunchable } from '../../lib/types.js';
import type { HostEntry, MsgPairNative, MsgListRecent, MsgStartHost, RecentProject, MsgListRecentResponse } from '../../lib/types.js';
import { sfxOriginMap, sfxPrefs, loadGitSync } from '../../lib/storage.js';
import { explainFetchError, explainSyncError } from '../../lib/git-error.js';
import { gitSyncEnabled, withGitSync } from '../../lib/git-sync-prefs.js';
import { hostRoot, samePath } from '../../lib/host-match.js';
import { connectHelp, startFailedHelp, type ConnectHelp, type ConnectState } from '../../lib/connect-help.js';
import { updateHelp } from '../../lib/update-help.js';
import { enterReviewError, pageProblem } from '../../lib/page-help.js';

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------

const root = document.querySelector<HTMLDivElement>('#sfx-popup-root')!;
const refreshBtn = document.getElementById('sfx-refresh-btn') as HTMLButtonElement;
const reviewBtn = document.getElementById('sfx-review-btn') as HTMLButtonElement;
const toggleErrorEl = document.getElementById('sfx-toggle-error') as HTMLElement;
const hintsCheckbox = document.getElementById('sfx-hints-checkbox') as HTMLInputElement;
const gitsyncCheckbox = document.getElementById('sfx-gitsync-checkbox') as HTMLInputElement;
const fetchCheckbox = document.getElementById('sfx-fetch-checkbox') as HTMLInputElement;
const gitsyncHintEl = document.getElementById('sfx-gitsync-hint') as HTMLElement;
const gitsyncDetailsEl = document.getElementById('sfx-gitsync-details') as HTMLDetailsElement;
const routingLineEl = document.getElementById('sfx-routing-line')!;

// Recent projects section
const recentSectionEl = document.getElementById('sfx-recent-section') as HTMLElement;
const recentListEl = document.getElementById('sfx-recent-list') as HTMLElement;

// Pairing banner elements (Phase 9 — additive, always in DOM)
const pairingBanner = document.getElementById('sfx-pairing-banner') as HTMLElement;
const pairingStatus = document.getElementById('sfx-pairing-status') as HTMLElement;
const pairBtn = document.getElementById('sfx-pair-btn') as HTMLButtonElement;
const pairingDetails = document.getElementById('sfx-pairing-details') as HTMLDetailsElement;
const pairingErrorDetail = document.getElementById('sfx-pairing-error-detail') as HTMLElement;

// ---------------------------------------------------------------------------
// Utility: safe text helpers (no innerHTML with host-provided strings)
// ---------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Partial<HTMLElementTagNameMap[K]>,
  ...children: (string | Node)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) Object.assign(node, attrs);
  for (const child of children) {
    if (typeof child === 'string') {
      node.appendChild(document.createTextNode(child));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

// ---------------------------------------------------------------------------
// Connection banner — what is wrong when nothing is connected, and one button to fix it
// ---------------------------------------------------------------------------

/** What the last refresh found; null when the service worker did not answer. */
let connect: ConnectState | null = null;
/** What the banner's button does. */
let bannerAction: () => Promise<void> = doStart;

function showHelp(help: ConnectHelp, failed: boolean, action: () => Promise<void>): void {
  bannerAction = action;
  pairingStatus.className = failed ? 'sfx-pairing-status--failed' : '';
  pairingStatus.replaceChildren(help.message, ...(help.command ? [el('code', { textContent: help.command })] : []));
  pairBtn.hidden = false;
  pairBtn.disabled = false;
  pairBtn.className = '';
  pairBtn.textContent = help.button;
  pairingErrorDetail.textContent = help.detail ?? '';
  pairingDetails.hidden = !help.detail;
  pairingDetails.open = false;
  pairingBanner.hidden = false;
}

/** Shows or hides the banner for the last refresh. */
function renderHelp(knownProjects: number): void {
  if (!connect) {
    showHelp({ message: 'The extension did not answer.', button: 'Try again' }, true, doRefresh);
    return;
  }
  const help = connectHelp(connect, knownProjects);
  if (help) showHelp(help, !!connect.failed, connect.failed ? doRefresh : doStart);
  else pairingBanner.hidden = true;
}

/** Starts the default project's host and pairs with it. */
async function doStart(): Promise<void> {
  pairingStatus.className = '';
  pairingStatus.textContent = 'Starting the host…';
  pairingDetails.hidden = true;
  pairBtn.disabled = true;
  pairBtn.classList.add('sfx-pairing');
  pairBtn.textContent = 'Starting…';

  let resp: { ok: boolean; name?: string; error?: string } | undefined;
  try {
    const msg: MsgPairNative = { type: SFX_MSG.PAIR_NATIVE };
    resp = await chrome.runtime.sendMessage(msg);
  } catch (err) {
    resp = { ok: false, error: String(err) };
  }

  if (!resp?.ok) {
    showHelp(startFailedHelp(resp?.error ?? 'The extension did not answer.'), true, doStart);
    pairBtn.focus();
    return;
  }
  await refreshConnections();
  await renderRecent();
  void renderRoutingLine();
  // Not colour alone: a dot and words.
  pairingStatus.className = 'sfx-pairing-status--paired';
  pairingStatus.textContent = '● Connected to ' + resp.name;
  pairBtn.hidden = true;
  pairingBanner.hidden = false;
  setTimeout(() => {
    pairingBanner.hidden = true;
    reviewBtn.focus();
  }, 1200);
}

/** Finds running hosts and pairs with them (in the service worker). */
async function refreshConnections(): Promise<void> {
  const resp = (await chrome.runtime
    .sendMessage({ type: SFX_MSG.REFRESH_HOSTS })
    .catch(() => undefined)) as { ok: boolean; connect?: ConnectState } | undefined;
  connect = resp?.connect ?? null;
}

// ---------------------------------------------------------------------------
// Recent projects — quick-connect list
// ---------------------------------------------------------------------------

/**
 * Fetch recent projects from the SW and render the section.
 * If there are no recent projects, the section stays hidden.
 */
async function renderRecent(): Promise<void> {
  let recent: RecentProject[] = [];

  try {
    const msg: MsgListRecent = { type: SFX_LIST_RECENT };
    const resp = await chrome.runtime.sendMessage(msg) as MsgListRecentResponse | null;

    if (resp?.ok) {
      recent = resp.recent;
    } else if (resp) {
      // SW returned an error response — log and leave section hidden
      console.error('[stikfix] renderRecent: SW error:', resp.error);
    }
    // null response → SW not ready; leave hidden silently (handled by catch below)
  } catch (err) {
    // SW may be starting — hide the section silently
    console.debug('[stikfix] renderRecent: SW not ready:', err);
  }

  renderHelp(recent.length);
  if (recent.length === 0) {
    recentSectionEl.hidden = true;
    return;
  }

  // A running host also writes the notes of sites that were given another folder.
  const served = connect?.connected.length ? Object.values(await sfxOriginMap.getValue().catch(() => ({}))) : [];

  // Clear and rebuild the list
  recentListEl.replaceChildren();

  for (const project of recent) {
    const ownHost = connect?.connected.includes(project.name) ?? false;
    const isLive = ownHost || served.some((folder) => samePath(folder, project.root));
    const launchable = isLaunchable(project);
    const displayPath = project.notesDir || project.root || '';

    // Status dot
    const dot = el('span');
    dot.className = isLive ? 'sfx-dot sfx-dot--green' : 'sfx-dot sfx-dot--grey';
    dot.setAttribute('title', isLive ? 'connected' : 'stopped');

    // Project name
    const nameEl = el('span');
    nameEl.className = 'sfx-recent-name';
    nameEl.textContent = project.name;

    // Secondary path line
    const infoCol = el('div');
    infoCol.className = 'sfx-recent-info';
    infoCol.appendChild(nameEl);

    if (displayPath) {
      const pathEl = el('span');
      pathEl.className = 'sfx-recent-path';
      pathEl.textContent = displayPath;
      pathEl.title = displayPath;  // full path on hover for truncated display
      infoCol.appendChild(pathEl);
    } else if (!launchable) {
      const noPathEl = el('span');
      noPathEl.className = 'sfx-recent-no-path';
      noPathEl.textContent = '(no path)';
      infoCol.appendChild(noPathEl);
    }

    // Row
    const row = el('button');
    row.type = 'button';
    row.className = 'sfx-recent-row';
    row.setAttribute('aria-label', `${project.name}, ${isLive ? 'running' : launchable ? 'stopped. Start it' : 'stopped'}`);
    row.disabled = !launchable;
    if (!launchable) {
      row.classList.add('sfx-recent-row--disabled');
      row.setAttribute('title', 'No project root — cannot launch');
    }
    row.appendChild(dot);
    row.appendChild(infoCol);

    // Quick-connect click handler (only when root is available)
    if (isLaunchable(project) && (ownHost || !isLive)) {
      const launchableProject = project; // narrowed: RecentProject & { root: string }
      row.addEventListener('click', () => {
        void doQuickConnect(row, dot, infoCol, launchableProject);
      });
    }

    recentListEl.appendChild(row);
  }

  recentSectionEl.hidden = false;
}

/**
 * Quick-connect a stopped (or already-running) project.
 * Shows a spinner on the row while in flight, then re-renders both
 * the host list and the recent list on success, or shows inline error on failure.
 */
async function doQuickConnect(
  row: HTMLButtonElement,
  dot: HTMLSpanElement,
  infoCol: HTMLDivElement,
  project: RecentProject & { root: string },
): Promise<void> {
  // Disable the row and show spinner
  row.classList.add('sfx-recent-row--connecting');
  dot.className = 'sfx-recent-spinner';

  // Remove any prior inline error from a previous attempt
  const priorError = infoCol.querySelector('.sfx-recent-error');
  if (priorError) {
    infoCol.removeChild(priorError);
  }

  const connectingHint = el('span');
  connectingHint.className = 'sfx-recent-path';
  connectingHint.textContent = 'Connecting…';
  infoCol.appendChild(connectingHint);

  let resp: { ok: true; name: string; port: number } | { ok: false; error: string } | null = null;
  try {
    const msg: MsgStartHost = { type: SFX_START_HOST, root: project.root };
    resp = await chrome.runtime.sendMessage(msg) as typeof resp;
  } catch (err) {
    resp = { ok: false, error: String(err) };
  } finally {
    // Always remove the "Connecting…" hint and spinner class
    infoCol.removeChild(connectingHint);
    row.classList.remove('sfx-recent-row--connecting');
  }

  if (resp && resp.ok) {
    // Re-render the recent list so the newly-connected host shows live status
    try {
      await refreshConnections();
      await renderRecent();
    } catch (err) {
      console.error('[stikfix] doQuickConnect re-render failed for', project.root, 'resp:', resp, err);
    }
    // Dot stays green regardless of refresh failure — connection succeeded
    dot.className = 'sfx-dot sfx-dot--green';
  } else {
    // Show inline error — never fail silently (project rule)
    console.error('[stikfix] doQuickConnect failed for', project.root, 'resp:', resp);
    dot.className = 'sfx-dot sfx-dot--grey';

    const errorEl = el('span');
    errorEl.className = 'sfx-recent-error';
    errorEl.setAttribute('role', 'alert');
    errorEl.textContent = resp?.error ?? 'Connection failed';
    infoCol.appendChild(errorEl);
  }
}

// ---------------------------------------------------------------------------
// Routing line
// ---------------------------------------------------------------------------

const NO_FOLDER = 'This site has no project folder yet. stikfix asks for one with your first note. If you already have notes for it, choose their folder in Review Mode.';

async function renderRoutingLine(): Promise<void> {
  routingLineEl.textContent = 'Checking this page…';
  routingLineEl.title = '';
  const project = await findRoute();
  await setActiveProject(project);
}

/** Say where notes from the active tab go; null when nowhere yet. */
async function findRoute(): Promise<ActiveProject | null> {
  let tab: chrome.tabs.Tab | undefined;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    routingLineEl.textContent = 'stikfix could not read the current tab.';
    return null;
  }

  const problem = pageProblem(tab?.url);
  if (problem) reviewBtn.disabled = true;
  if (problem || !tab?.id || !tab.url) {
    routingLineEl.textContent = problem;
    return null;
  }

  const resp = await chrome.runtime
    .sendMessage({ type: SFX_MSG.GET_ROUTE, tabId: tab.id, origin: new URL(tab.url).origin })
    .catch(() => null);
  if (!resp?.ok || !resp.host) {
    routingLineEl.textContent = NO_FOLDER;
    return null;
  }
  const host = resp.host as HostEntry;
  routingLineEl.textContent = `Notes from this site go to ${host.displayName ?? host.name}.`;
  routingLineEl.title = host.notesDir;
  return { tabId: tab.id, folder: hostRoot(host) };
}

// ---------------------------------------------------------------------------
// Refresh (sends REFRESH_HOSTS to SW, then re-renders)
// ---------------------------------------------------------------------------

async function doRefresh(): Promise<void> {
  refreshBtn.disabled = true;
  refreshBtn.textContent = 'Refreshing…';

  await refreshConnections();
  await renderRecent();
  await renderRoutingLine();

  refreshBtn.disabled = false;
  refreshBtn.textContent = 'Refresh';
}

refreshBtn.addEventListener('click', doRefresh);

// ---------------------------------------------------------------------------
// Review Mode toggle — state helpers
// ---------------------------------------------------------------------------

function setReviewBtnEnter(): void {
  reviewBtn.textContent = 'Enter Review Mode';
  reviewBtn.className = '';
}

function setReviewBtnExit(): void {
  reviewBtn.textContent = 'Exit Review Mode';
  reviewBtn.className = 'sfx-exit-mode';
}

function setReviewBtnGrant(): void {
  reviewBtn.textContent = 'Grant page access to enter Review Mode';
  reviewBtn.className = 'sfx-grant-mode';
}

function showToggleError(msg: string): void {
  toggleErrorEl.textContent = msg;
  toggleErrorEl.hidden = false;
}

function clearToggleError(): void {
  toggleErrorEl.hidden = true;
  toggleErrorEl.textContent = '';
}

// ---------------------------------------------------------------------------
// Review Mode state — track per active tab via sfxPrefs.reviewMode
// ---------------------------------------------------------------------------

let reviewModeActive = false;

async function loadReviewState(): Promise<void> {
  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    return;
  }

  const tab = tabs[0];
  if (!tab?.id) return;

  try {
    const prefs = await sfxPrefs.getValue();
    const active = prefs.reviewMode[String(tab.id)] ?? false;
    reviewModeActive = active;
    if (active) {
      setReviewBtnExit();
    } else {
      setReviewBtnEnter();
    }
  } catch {
    // Default to Enter state
  }
}

// ---------------------------------------------------------------------------
// Show-hints preference — checkbox load + persist
// ---------------------------------------------------------------------------

/** Load the showHints pref into the checkbox (default true when undefined). */
async function loadHintsPref(): Promise<void> {
  try {
    const prefs = await sfxPrefs.getValue();
    // Treat missing/legacy as default ON (prefs persisted before showHints existed)
    hintsCheckbox.checked = prefs.showHints !== false;
  } catch {
    hintsCheckbox.checked = true;
  }
}

// Persist on change — read-modify-write so reviewMode is preserved (never clobbered).
hintsCheckbox.addEventListener('change', () => {
  void (async () => {
    try {
      const prefs = await sfxPrefs.getValue();
      prefs.showHints = hintsCheckbox.checked;
      await sfxPrefs.setValue(prefs);
    } catch {
      // Non-fatal — the next open re-reads current state
    }
  })();
});

// ---------------------------------------------------------------------------
// Git-sync preference — per-project checkbox load + persist
//
// Stored per project folder (lib/git-sync-prefs.ts). The folder is only known once
// renderRoutingLine() resolves the active tab's route, so `activeProject` tracks
// it and setActiveProject() keeps the checkbox and its hint in step.
// ---------------------------------------------------------------------------


interface ActiveProject {
  tabId: number;
  folder: string | undefined;
}

let activeProject: ActiveProject | null = null;

function hideGitSyncHint(): void {
  gitsyncHintEl.hidden = true;
  gitsyncHintEl.textContent = '';
  gitsyncDetailsEl.hidden = true;
  gitsyncHintEl.classList.remove('sfx-gitsync-hint--error');
}

function showGitSyncHint(text: string, isError: boolean, details = ''): void {
  gitsyncDetailsEl.hidden = !details;
  gitsyncDetailsEl.querySelector('p')!.textContent = details;
  gitsyncHintEl.textContent = text;
  gitsyncHintEl.hidden = false;
  gitsyncHintEl.classList.toggle('sfx-gitsync-hint--error', isError);
}

/**
 * Best-effort gitRepo/gitSyncStatus probe (SFX_GET_GIT_STATUS → SW → host
 * GET /git-status). Fire-and-forget from setActiveProject() — NEVER awaited by the
 * routing-line render path, so a slow/dead host cannot delay popup rendering.
 * A failed/timed-out probe leaves the checkbox enabled with no hint (host
 * no-ops when the project isn't a git repo).
 */
type GitStatusProbeResponse =
  | {
      ok: true;
      gitRepo?: boolean;
      gitSyncStatus?: { ok: boolean; error?: string; waiting?: boolean; unsent?: boolean; at: number } | null;
      /** Missing: the host is too old to fetch. */
      fetchStatus?: { ok: boolean; error?: string; at: number } | null;
      privateFilesWarning?: string;
    }
  | { ok: false; error: string }
  | null;

const NO_REPO =
  'There is no git repository in this project\'s folder, so notes can\'t be synced. To use this, run "git init" there and add a remote, or choose a folder that is in a repository.';

async function probeGitStatus(project: ActiveProject): Promise<void> {
  let resp: GitStatusProbeResponse = null;
  try {
    resp = (await chrome.runtime.sendMessage({ type: SFX_GET_GIT_STATUS, tabId: project.tabId })) as GitStatusProbeResponse;
  } catch {
    resp = null;
  }

  // Stale-response guard: the active project may have changed while this probe
  // was in flight (Refresh clicked again, different tab focused) — drop it.
  if (activeProject !== project) return;

  if (!resp || !resp.ok) return; // silent — checkbox stays enabled, no hint

  if (resp.gitRepo === false) {
    gitsyncCheckbox.disabled = fetchCheckbox.disabled = true;
    showGitSyncHint(NO_REPO, false);
    return;
  }

  // at 0: found in git, not by a sync. That matters only to those who sync.
  const waiting = resp.gitSyncStatus?.waiting && (resp.gitSyncStatus.at > 0 || gitsyncCheckbox.checked);

  // A leaked token outranks a failed sync.
  if (resp.privateFilesWarning) {
    showGitSyncHint(resp.privateFilesWarning, true);
  } else if (resp.gitSyncStatus && resp.gitSyncStatus.ok === false) {
    const { text, details } = explainSyncError(resp.gitSyncStatus.error ?? '');
    showGitSyncHint(`The last sync failed. ${text}`, true, details);
  } else if (fetchCheckbox.checked && resp.fetchStatus === undefined) {
    showGitSyncHint('This stikfix host is too old to fetch notes. Update it.', true);
  } else if (fetchCheckbox.checked && resp.fetchStatus?.ok === false) {
    const { text, details } = explainFetchError(resp.fetchStatus.error ?? '');
    showGitSyncHint(`Some notes of others may be missing here. ${text}${waiting ? ' Your own notes go out with your next "git push".' : ''}`, true, details);
  } else if (waiting) {
    showGitSyncHint('You have commits that are not pushed. Your notes are saved and go out with your next "git push".', false);
  } else if (resp.gitSyncStatus?.unsent && gitsyncCheckbox.checked) {
    showGitSyncHint('Some notes are saved here but not on the remote yet. They go out with your next note.', false);
  } else {
    hideGitSyncHint();
  }
}

/**
 * Update activeProject + the checkbox's checked/enabled state for the newly
 * resolved (or lost) route, then kick off a non-blocking gitRepo status probe.
 * Called from renderRoutingLine() at every return point.
 */
async function setActiveProject(project: ActiveProject | null): Promise<void> {
  activeProject = project;

  try {
    gitsyncCheckbox.checked = gitSyncEnabled(await loadGitSync(), project?.folder);
    fetchCheckbox.checked = gitSyncEnabled((await sfxPrefs.getValue()).fetchNotes, project?.folder);
  } catch {
    gitsyncCheckbox.checked = fetchCheckbox.checked = false;
  }

  if (!project?.folder) {
    gitsyncCheckbox.disabled = fetchCheckbox.disabled = true;
    hideGitSyncHint();
    return;
  }

  // Enabled by default while the best-effort probe is in flight (or if it
  // never resolves) — the host no-ops when the project isn't a git repo.
  gitsyncCheckbox.disabled = fetchCheckbox.disabled = false;
  hideGitSyncHint();

  void probeGitStatus(project);
}

// Persist on change — read-modify-write so other prefs are preserved (never clobbered).
gitsyncCheckbox.addEventListener('change', () => {
  void (async () => {
    const folder = activeProject?.folder;
    if (!folder) return;
    try {
      const gitSync = withGitSync(await loadGitSync(), folder, gitsyncCheckbox.checked);
      const prefs = { ...(await sfxPrefs.getValue()), gitSync };
      await sfxPrefs.setValue(prefs);
    } catch {
      // Non-fatal — the next open re-reads current state
    }
  })();
});

fetchCheckbox.addEventListener('change', () => {
  const project = activeProject;
  const folder = project?.folder;
  if (!folder) return;
  void (async () => {
    try {
      const prefs = await sfxPrefs.getValue();
      await sfxPrefs.setValue({ ...prefs, fetchNotes: withGitSync(prefs.fetchNotes, folder, fetchCheckbox.checked) });
      await probeGitStatus(project); // says so if the host is too old
    } catch {
      // Non-fatal — the next open re-reads current state
    }
  })();
});

// ---------------------------------------------------------------------------
// Review Mode toggle click handler
//
// CRITICAL ORDERING (Pattern 3 / Pitfall 3):
//   chrome.permissions.request MUST be the FIRST awaited call.
//   Any storage read or chrome.tabs.query BEFORE the request breaks the
//   gesture chain — Chrome silently rejects the permission dialog.
// ---------------------------------------------------------------------------

reviewBtn.addEventListener('click', async () => {
  clearToggleError();
  reviewBtn.disabled = true;

  // ── EXIT branch ────────────────────────────────────────────────────────────
  if (reviewModeActive) {
    let tab: chrome.tabs.Tab | undefined;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs[0];
    } catch {
      showToggleError('Could not query active tab.');
      reviewBtn.disabled = false;
      return;
    }

    if (!tab?.id) {
      showToggleError('No active tab.');
      reviewBtn.disabled = false;
      return;
    }

    try {
      await chrome.runtime.sendMessage({
        type: SFX_MSG.EXIT_REVIEW,
        tabId: tab.id,
      });
    } catch {
      // Best-effort — content script may already be gone
    }

    // Update prefs
    try {
      const prefs = await sfxPrefs.getValue();
      prefs.reviewMode[String(tab.id)] = false;
      await sfxPrefs.setValue(prefs);
    } catch {
      // Non-fatal
    }

    reviewModeActive = false;
    setReviewBtnEnter();
    reviewBtn.disabled = false;
    return;
  }

  // ── ENTER branch ───────────────────────────────────────────────────────────
  // STEP 1: permission request — MUST be the FIRST awaited call (user gesture).
  // DO NOT insert any chrome.storage or chrome.tabs call before this line.
  // Chrome closes this popup while it asks, so the background carries on after "Allow".
  // Not awaited, or the click would no longer count for the request.
  void chrome.runtime.sendMessage({ type: SFX_MSG.ENTER_ON_ALLOW }).catch(() => undefined);
  let granted: boolean;
  try {
    granted = await chrome.permissions.request({
      origins: ['<all_urls>'],
    });
  } catch {
    granted = false;
  }

  if (!granted) {
    setReviewBtnGrant();
    showToggleError('stikfix can only show notes on a page if you allow it. Click the button again and choose Allow.');
    reviewBtn.disabled = false;
    return;
  }

  // STEP 2: only after grant — query the active tab and send ENTER_REVIEW
  let tab: chrome.tabs.Tab | undefined;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs[0];
  } catch {
    showToggleError('Could not query active tab.');
    reviewBtn.disabled = false;
    return;
  }

  if (!tab?.id || !tab.url) {
    showToggleError('No active tab URL.');
    reviewBtn.disabled = false;
    return;
  }

  let origin: string;
  try {
    origin = new URL(tab.url).origin;
  } catch {
    showToggleError('Active tab has no valid URL.');
    reviewBtn.disabled = false;
    return;
  }

  let resp: { ok: boolean; route?: HostEntry | null; error?: string } | null = null;
  try {
    resp = await chrome.runtime.sendMessage({
      type: SFX_MSG.ENTER_REVIEW,
      tabId: tab.id,
      origin,
    });
  } catch (err) {
    showToggleError('SW error: ' + String(err));
    reviewBtn.disabled = false;
    return;
  }

  if (!resp || !resp.ok) {
    showToggleError(enterReviewError(resp?.error ?? 'Could not enter Review Mode.', tab.url));
    reviewBtn.disabled = false;
    return;
  }

  // Update prefs + UI
  try {
    const prefs = await sfxPrefs.getValue();
    prefs.reviewMode[String(tab.id)] = true;
    await sfxPrefs.setValue(prefs);
  } catch {
    // Non-fatal
  }

  reviewModeActive = true;
  setReviewBtnExit();
  reviewBtn.disabled = false;

  // Update routing line to reflect the route returned
  if (resp.route) {
    const host = resp.route;
    routingLineEl.textContent =
      '→ ' + (host.displayName ?? host.name) + ' · ' + host.notesDir;
  }

  // Review Mode is now active — close the popup so the user lands straight on
  // the page (no extra click to dismiss). Success path only.
  window.close();
});

// ---------------------------------------------------------------------------
// Banner button
// ---------------------------------------------------------------------------

pairBtn.addEventListener('click', () => void bannerAction());

// ---------------------------------------------------------------------------
// Initialization — runs on popup open
// ---------------------------------------------------------------------------

async function renderVersion(): Promise<void> {
  const versionEl = document.getElementById('sfx-version')!;
  versionEl.textContent = `Version ${chrome.runtime.getManifest().version}`;
  const resp = (await chrome.runtime
    .sendMessage({ type: SFX_MSG.GET_UPDATE })
    .catch(() => undefined)) as { newer?: string | null; newerHost?: string | null; installed?: boolean } | undefined;
  if (resp?.newerHost) {
    versionEl.append(
      `. The host is already on ${resp.newerHost}. The extension follows by itself once no note is open. If it doesn't, restart the browser or `,
      el('a', {
        href: 'https://github.com/omernesh/stikfix#staying-up-to-date',
        target: '_blank',
        textContent: 'load it again',
      }),
      '.',
    );
    return;
  }
  if (!resp?.newer) return;
  const help = updateHelp(resp.installed);
  versionEl.append(
    ' · ',
    el('a', {
      href: 'https://github.com/omernesh/stikfix/releases/latest',
      target: '_blank',
      textContent: `${resp.newer} is out`,
    }),
    el('p', { textContent: help.text }),
    ...(help.command ? [el('code', { textContent: help.command })] : []),
  );
}

async function init(): Promise<void> {
  // Auto-connect on popup open: discover running hosts + silently fetch their
  // tokens (REFRESH_HOSTS → autoConnectDiscovered in the SW). This is what makes
  // "start the host, open the popup, it's connected" work without any token
  // entry. Best-effort — never blocks the render below.
  await refreshConnections();
  await renderRecent();
  await loadReviewState();
  await loadHintsPref();
  await renderRoutingLine();
  await renderVersion();
  if (!pairingBanner.hidden) pairBtn.focus();
}

init().catch(err => {
  // Fail-safe: show a minimal error rather than a blank popup
  const errEl = el('p');
  errEl.style.cssText = 'color:#dc2626;padding:12px;font-size:12px';
  errEl.textContent = 'Error loading popup: ' + String(err);
  root.appendChild(errEl);
});
