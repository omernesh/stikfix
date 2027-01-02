/**
 * stikfix service worker — the SOLE HTTP client for localhost.
 *
 * Architecture invariants (enforced by design):
 *  - ONLY this file fetches http://127.0.0.1/* — content scripts and the
 *    popup MUST NEVER reach localhost directly (Chrome LNA + CORS block).
 *  - Storage is re-read at the top of EVERY handler (MV3 SW is ephemeral;
 *    globals are zeroed after ~30s idle — Pitfall 1).
 *  - Every async handler MUST return literal `true` synchronously so Chrome
 *    keeps the message channel open for sendResponse (Pitfall 2).
 *
 * Security (STRIDE T-03-01, T-03-02, T-03-04):
 *  - Origin is always derived from chrome.tabs.get(tabId).url — never trusted
 *    from the message body (T-03-01 anti-spoof).
 *  - Tokens live only in chrome.storage.local; never exposed to page/CS.
 *  - The relay is the only localhost path; content-script fetch is forbidden.
 */

import type { DraftTabs } from '../lib/drafts.js';
import { SFX_MSG, SFX_SET_ROUTE, SFX_GET_GIT_STATUS, SFX_GET_TAB_ID, SFX_DRAFT_TABS, SFX_CAPTURE_TAB, SFX_LIST_ANNOTATIONS, SFX_EDIT_ANNOTATION, SFX_DELETE_ANNOTATION, SFX_GET_SCREENSHOT, SFX_LIST_RECENT, SFX_START_HOST } from '../lib/types.js';
import type {
  SfxMessage,
  SfxResponse,
  HostEntry,
  RecentProject,
  StorageState,
  AnnotationPayload,
  MsgCaptureTab,
  MsgAddHost,
  MsgRemoveHost,
  MsgListAnnotations,
  MsgEditAnnotation,
  MsgDeleteAnnotation,
  MsgGetScreenshot,
  MsgListRecentResponse,
} from '../lib/types.js';
import { basenameOf, isFolderValue, rootFromNotesDir } from '../lib/path-utils.js';
import {
  sfxRegistry,
  sfxTokens,
  sfxOriginMap,
  sfxPrefs,
  sfxRecent,
  sfxKnowsNotes,
  sfxWelcomed,
  loadStorageState,
  loadGitSync,
} from '../lib/storage.js';
import { pullSharedSettings } from '../lib/shared-settings-io.js';
import { gitSyncEnabled } from '../lib/git-sync-prefs.js';
import { discoverHosts, probePort } from '../lib/discovery.js';
import { resolveRoute, reconcileRegistry, withRegistryNames } from '../lib/routing.js';
import { hostRoot, pickHostForFolder, samePath } from '../lib/host-match.js';
import { describeErrorResponse, relayFetchWithRepair } from '../lib/relay.js';
import type { RelayDeps } from '../lib/relay.js';
import { createUpdateMonitor, isNewer } from '../lib/update-monitor.js';
import { pruneDrafts, type DraftArea } from '../lib/drafts.js';
import type { ConnectState } from '../lib/connect-help.js';
// Explicit import (matches what WXT auto-import injects) so this module also
// type-checks and runs under the plain-Node lib test pipeline (tsconfig.lib).
import { defineBackground } from 'wxt/utils/define-background';

// ---------------------------------------------------------------------------
// Type aliases for handler return shapes
// ---------------------------------------------------------------------------

type RouteResponse =
  | ({ ok: true; host: HostEntry; mapped?: boolean })
  | ({ ok: false; error: string; reason?: 'unmapped'; origin?: string });

type AnnotationResponse =
  | ({ ok: true; file: string; serial: string; syncError?: string; syncing?: number })
  // D-04: structured discriminator so the content script can open the folder
  // dialog (PICK_FOLDER) and retry once when an origin has no mapping at all.
  | ({ ok: false; error?: string; reason?: 'needs-folder'; origin?: string });

type EnterReviewResponse = SfxResponse<{ route: HostEntry | null }>;
type ExitReviewResponse = { ok: true } | { ok: false; error: string };
type RefreshResponse = SfxResponse<{ count: number; hosts: string[]; connect: ConnectState }>;

// ---------------------------------------------------------------------------
// refreshHosts — EXT-04/EXT-10: discover + reconcile + persist
// ---------------------------------------------------------------------------

/**
 * Run a full discovery cycle and reconcile the persisted registry by
 * name+origin (not port). This means a host that restarted on a new port
 * will re-bind correctly without losing its user-entered token.
 *
 * Called on:
 *  - REFRESH_HOSTS message
 *  - ENTER_REVIEW message (fresh discovery before injection)
 *  - SW wake events (onStartup, onInstalled)
 */
async function refreshHosts(): Promise<HostEntry[]> {
  return saveDiscovered(await discoverHosts());
}

/** Merge discovered hosts into the registry; returns them under their registry names. */
async function saveDiscovered(discovered: HostEntry[]): Promise<HostEntry[]> {
  const [registry, tokens] = await Promise.all([sfxRegistry.getValue(), sfxTokens.getValue()]);
  const named = withRegistryNames(registry, discovered);
  await sfxRegistry.setValue(reconcileRegistry(registry, named, tokens));
  for (const host of named) updateMonitor.hostSeen(host.version).catch(console.error);
  return named;
}

// ---------------------------------------------------------------------------
// readPageSelfId — injected via executeScript({func}) into the page context
// Returns meta[name="stikfix-project"] content or window.__stikfix_project
// ---------------------------------------------------------------------------

function readPageSelfId(): string | null {
  const meta = document.querySelector('meta[name="stikfix-project"]');
  if (meta) return meta.getAttribute('content');
  return (window as unknown as Record<string, unknown>).__stikfix_project as string ?? null;
}

// ---------------------------------------------------------------------------
// origin→folder routing helpers (D-04 / 09-05)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Recent-projects helpers (Features 3 & 4)
// ---------------------------------------------------------------------------

/** Max recent projects retained (most-recent-first). */
const RECENT_CAP = 8;

/**
 * Upsert a project into sfxRecent (Features 3 & 4). Dedupe by `root` (fallback
 * `name`), move the matched entry to the front, merge new non-empty fields onto
 * it, stamp lastUsed=now, and cap the list at RECENT_CAP.
 *
 * Re-reads sfxRecent at call time (Pitfall 1 — no module-level cache). Never
 * throws to callers; best-effort recording must not break the primary flow.
 */
async function recordRecent(
  partial: Partial<RecentProject> & { name: string }
): Promise<void> {
  try {
    const list = await sfxRecent.getValue();
    const key = partial.root ?? partial.name;
    const matches = (e: RecentProject) => (e.root ?? e.name) === key;

    const existing = list.find(matches);
    const rest = list.filter((e) => !matches(e));

    // Merge: start from the existing entry (if any), overlay only non-empty
    // incoming fields so a later call with a missing origin/port never clobbers
    // a previously-known value.
    const merged: RecentProject = {
      name: partial.name || existing?.name || key,
      notesDir: partial.notesDir ?? existing?.notesDir ?? '',
      lastUsed: Date.now(),
    };
    const root = partial.root ?? existing?.root;
    if (root !== undefined && root !== '') merged.root = root;
    const port = partial.port ?? existing?.port;
    if (typeof port === 'number' && port > 0) merged.port = port;
    const origin = partial.origin ?? existing?.origin;
    if (origin !== undefined && origin !== '') merged.origin = origin;

    const next = [merged, ...rest].slice(0, RECENT_CAP);
    await sfxRecent.setValue(next);
  } catch (e: unknown) {
    console.debug('[stikfix] recordRecent failed (non-fatal):', e);
  }
}

/**
 * Shared route resolution for the read/edit/delete/screenshot relays (D-04).
 *
 * Mirrors handleSendAnnotation precedence: origin→folder (paired host +
 * targetDir) ▸ origin→host (no targetDir) ▸ error. Unlike SEND, the CRUD relays
 * always operate on an already-mapped origin (the chip wouldn't have rendered
 * otherwise), so the no-mapping case is a plain error here rather than
 * needs-folder. Returns the resolved host plus the optional targetDir, or an
 * error string to forward to the caller.
 */
function resolveFolderAwareRoute(
  origin: string,
  state: StorageState
):
  | { ok: true; host: HostEntry; targetDir?: string }
  | { ok: false; error: string; reason?: 'unmapped' } {
  const mappedValue = state.originMap[origin];
  if (isFolderValue(mappedValue)) {
    const paired = pickHostForFolder(state.registry, state.tokens, mappedValue);
    if (!paired) return { ok: false, error: 'Pair with the host first' };
    return { ok: true, host: paired, targetDir: mappedValue };
  }
  const routed = resolveRoute(origin, state, { singleHostFallback: false });
  // reason:'unmapped' lets callers (pin-loader) treat a fresh origin as "no pins
  // yet" rather than a hard error — there is simply no folder/host chosen.
  if (!routed) return { ok: false, error: `No host mapped for origin: ${origin}`, reason: 'unmapped' };
  return { ok: true, host: routed };
}

/** Append ?targetDir= to a relay path when the origin maps to a folder (D-04). */
function withTargetDir(path: string, targetDir?: string): string {
  if (targetDir === undefined) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}targetDir=${encodeURIComponent(targetDir)}`;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleRefreshHosts(): Promise<RefreshResponse> {
  // Discover + reconcile + persist AND silently fetch a token for any newly
  // discovered host (Feature 2 auto-connect). Running this on every Refresh /
  // popup-open means starting a host AFTER Chrome is already up connects it
  // with no manual token entry — the user just opens the popup. autoConnect
  // calls refreshHosts() internally (discover+reconcile), so the registry is
  // current afterward.
  const connect = await autoConnectDiscovered();
  const registry = await sfxRegistry.getValue();
  const hosts = Object.keys(registry);
  return { ok: true, count: hosts.length, hosts, connect };
}

async function handleEnterReview(
  tabId: number
): Promise<EnterReviewResponse> {
  // Discover + reconcile first (EXT-04/EXT-10)
  await refreshHosts();
  await pullSharedSettings();

  // Re-read state after reconcile
  const state = await loadStorageState();

  // Get origin from chrome API — page cannot spoof this (T-03-01)
  const tab = await chrome.tabs.get(tabId);
  const origin = tab.url ? new URL(tab.url).origin : null;
  const route = origin ? resolveRoute(origin, state, { singleHostFallback: false }) : null;

  // Inject the on-demand content script (EXT-02 / D-04 / Pitfall 4)
  // WXT output path: entrypoints/review.content/index.ts → content-scripts/review.js
  // Use chrome.scripting (not browser.scripting) because WXT restricts browser.scripting
  // files[] to ScriptPublicPath[] — a generated type that only includes currently-known
  // build outputs. content-scripts/review.js will appear after Plan 03-04 adds the
  // review.content entrypoint. chrome.scripting takes files: string[] without restriction.
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content-scripts/review.js'],
  });

  // A4 CSS fallback: insert CSS separately in case WXT does not auto-inject
  // it alongside the runtime-registered script. Plan 03-04 will confirm/remove.
  // Pre-authorized per 03-01-SUMMARY.md.
  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ['content-scripts/review.css'],
    });
  } catch {
    // If the CSS file doesn't exist yet (pre-04), ignore — not blocking
  }

  // Mark tab as in review mode
  const prefs = await sfxPrefs.getValue();
  prefs.reviewMode[String(tabId)] = true;
  await sfxPrefs.setValue(prefs);

  return { ok: true, route };
}

/** The tab for which the popup asked for the page permission, until the user answers. */
const ASKED_TAB = 'sfx:askedTab';
const ASKED_MS = 5 * 60_000;

async function rememberAskedTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id !== undefined) await chrome.storage.session.set({ [ASKED_TAB]: { id: tab.id, at: Date.now() } });
}

/** The user allowed it. The popup is usually gone by now; if it is not, entering twice is harmless. */
async function enterAfterAllow(): Promise<void> {
  const asked = (await chrome.storage.session.get(ASKED_TAB))[ASKED_TAB] as { id: number; at: number } | undefined;
  await chrome.storage.session.remove(ASKED_TAB);
  if (!asked || Date.now() - asked.at >= ASKED_MS) return;
  try {
    await handleEnterReview(asked.id);
  } catch (err) {
    // No extension may touch this page. The popup says so, and is the only place that can.
    await chrome.action.openPopup?.();
    throw err;
  }
}

async function handleExitReview(tabId: number): Promise<ExitReviewResponse> {
  // Re-read storage at handler top (Pitfall 1)
  const prefs = await sfxPrefs.getValue();

  // Clear review mode pref for this tab
  delete prefs.reviewMode[String(tabId)];
  await sfxPrefs.setValue(prefs);

  // Ask the content script to unmount via a direct runtime message (best-effort).
  // WR-07: using chrome.tabs.sendMessage (same-world, extension-only channel)
  // instead of injecting a page CustomEvent which any page script can forge/suppress.
  // ctx.onInvalidated in the CS is the safety net if the CS is already gone.
  try {
    await chrome.tabs.sendMessage(tabId, { type: SFX_MSG.EXIT_REVIEW, tabId });
  } catch {
    // Tab may have been closed or CS not injected — not an error
  }

  return { ok: true };
}

async function handleGetRoute(
  tabId: number,
  _originFromMsg: string  // IN-02: kept for API compat; tab.url is always used
): Promise<RouteResponse> {
  await pullSharedSettings();
  // Re-read storage at handler top (Pitfall 1)
  const state = await loadStorageState();

  // Derive origin from the tab URL — not the message (T-03-01).
  // IN-02: if tab.url is missing (discarded/loading tab), return an error
  // rather than falling back to the page-supplied originFromMsg.
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) {
    return { ok: false, error: 'Cannot determine tab origin (tab has no URL)' };
  }
  const origin = new URL(tab.url).origin;

  // D-04: a folder-mapped origin resolves SILENTLY to the paired host (no
  // dropdown, no dialog on subsequent notes). The chip shows the chosen folder
  // as the routed label and Send rides targetDir in SEND_ANNOTATION. This MUST
  // precede resolveRoute so a folder mapping is never misread as "unmapped".
  const mappedValue = state.originMap[origin];
  if (isFolderValue(mappedValue)) {
    const paired = pickHostForFolder(state.registry, state.tokens, mappedValue);
    if (paired) {
      // Label the chip with the folder, not with whichever host serves it —
      // pairing one project's name with another's path misled users (issue #2).
      // Display only: the host re-validates the real targetDir on every write.
      return {
        ok: true,
        host: { ...paired, root: mappedValue, notesDir: mappedValue, displayName: basenameOf(mappedValue) },
      };
    }
    // Folder mapped but no paired host yet — fall through to the dropdown so the
    // user can pair, rather than dead-ending.
  }

  // Step 1 + 2: advertised or persisted (origin→host) mapping.
  // D-04: single-host auto-select OFF so an unmapped origin shows as needs-folder
  // (drives the folder dialog) rather than silently binding to the one host.
  let route = resolveRoute(origin, state, { singleHostFallback: false });
  if (route) {
    return { ok: true, host: route };
  }

  // Step 3: page self-id probe (EXT-08)
  let projectName: string | null = null;
  try {
    // IN-05: use chrome.scripting consistently (browser.scripting is also valid
    // for func: injections but chrome.scripting is used throughout this file).
    const probeResult = await chrome.scripting.executeScript({
      target: { tabId },
      func: readPageSelfId,
    });
    // WR-06: validate result before using as a storage key — the page controls
    // window.__stikfix_project and could supply a non-string or large value.
    const raw = probeResult[0]?.result;
    projectName = (typeof raw === 'string' && raw.length > 0 && raw.length < 128)
      ? raw
      : null;
  } catch {
    // Page may not allow scripting — not an error
  }

  if (projectName && state.registry[projectName]) {
    // Persist origin → name so this lookup never has to probe again (EXT-08)
    const originMap = await sfxOriginMap.getValue();
    originMap[origin] = projectName;
    await sfxOriginMap.setValue(originMap);

    // Re-read state with the new mapping to resolve cleanly
    const updatedState = await loadStorageState();
    route = resolveRoute(origin, updatedState);
    if (route) {
      return { ok: true, host: route, mapped: true };
    }
  }

  // Step 4: no route found — caller shows one-time dropdown.
  // WR-03: use a structured 'reason' discriminator instead of an in-band
  // error string prefix so callers can branch on type, not string-match.
  return { ok: false, error: `No route for ${origin}`, reason: 'unmapped', origin } as const;
}

/**
 * SET_ROUTE — persists a user's one-time dropdown selection.
 * Called from popup or content script when user picks a host from the dropdown.
 * After this call, GET_ROUTE will resolve via step 2 (originMap) without a probe.
 */
async function handleSetRoute(
  tabId: number,
  hostName: string
): Promise<SfxResponse<{ host: HostEntry }>> {
  // Re-read storage at handler top (Pitfall 1)
  const state = await loadStorageState();

  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) {
    return { ok: false, error: 'No URL for tab' };
  }
  const origin = new URL(tab.url).origin;

  if (!state.registry[hostName]) {
    return { ok: false, error: `Unknown host: ${hostName}` };
  }

  // Persist origin → name (EXT-07/EXT-08 — never re-ask after this)
  const originMap = await sfxOriginMap.getValue();
  originMap[origin] = hostName;
  await sfxOriginMap.setValue(originMap);

  const updatedState = await loadStorageState();
  const route = resolveRoute(origin, updatedState);
  if (route) {
    // Recent-projects: record the routed host (Features 3 & 4). notesDir/port
    // come from the reconciled registry; root is derived from notesDir; origin
    // is the one just routed here.
    await recordRecent({
      name: route.name,
      notesDir: route.notesDir,
      root: rootFromNotesDir(route.notesDir),
      port: route.port > 0 ? route.port : undefined,
      origin,
    });
    return { ok: true, host: route };
  }
  return { ok: false, error: 'Route resolve failed after SET_ROUTE persist' };
}

/** Live bindings for the self-healing relay (lib/relay.ts). */
const relayDeps: RelayDeps = {
  fetchImpl: fetch,
  discover: discoverHosts,
  saveDiscovered,
  loadTokens: () => sfxTokens.getValue(),
  fetchToken: async (host) => {
    const root = hostRoot(host);
    // Without a root the native host would answer for its DEFAULT project.
    if (!root) return { ok: false, error: 'its project folder is unknown' };
    return fetchTokenViaNative(root, host);
  },
};

/**
 * SEND_ANNOTATION — the single localhost relay fetch (EXT-05, T-03-01, T-03-04).
 *
 * Security:
 *  - Origin derived from chrome.tabs.get(tabId).url — NOT from the message body
 *    (T-03-01: page cannot spoof which host its notes go to).
 *  - Token attached inside this SW only — never seen by content script (T-03-02).
 *  - Relay never throws to the content script — all errors become {ok:false,error}.
 */
async function handleSendAnnotation(
  tabId: number,
  payload: AnnotationPayload
): Promise<AnnotationResponse> {
  // 1. Re-read storage (MV3 SW may have been recycled — Pitfall 1). First, so that a
  //    switch turned off in another browser is off for this note too.
  await pullSharedSettings();
  const state = await loadStorageState();

  // 2. Derive origin from the tab URL (anti-spoof — T-03-01)
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) {
    return { ok: false, error: 'Cannot determine tab origin' };
  }
  const origin = new URL(tab.url).origin;

  // 3. Resolve route with D-04 precedence:
  //    (1) origin→folder (09-04 entries) → paired host + targetDir
  //    (2) origin→host (Phase 3) → host default notesDir, NO targetDir (back-compat)
  //    (3) neither → {ok:false, reason:'needs-folder'} so the CS opens the dialog
  let host: HostEntry;
  let targetDir: string | undefined;

  const mappedValue = state.originMap[origin];
  if (isFolderValue(mappedValue)) {
    // (1) Folder-mapped origin — send to the paired host with the chosen folder.
    const paired = pickHostForFolder(state.registry, state.tokens, mappedValue);
    if (!paired) {
      return { ok: false, error: 'Pair with the host first' };
    }
    host = paired;
    targetDir = mappedValue;
  } else {
    // (2) Existing origin→host routing (UNCHANGED). resolveRoute also handles
    //     advertised-origin + single-host auto-select. No targetDir is attached.
    const routed = resolveRoute(origin, state, { singleHostFallback: false });
    if (!routed) {
      // (3) No mapping at all — signal the content script to pick a folder.
      return { ok: false, reason: 'needs-folder', origin };
    }
    host = routed;
  }

  if (!host.token) {
    return {
      ok: false,
      error: `No token set for host "${host.name}" — enter it in the popup`,
    };
  }

  // 4. Relay fetch — SW has host_permissions, exempt from LNA and CORS (EXT-05)
  //    This is the ONLY fetch to 127.0.0.1 in the extension (T-03-04).
  //    For folder-mapped origins, targetDir rides in the POST body; the host
  //    re-validates it and confines the write to <targetDir>/notes (D-04).
  // requestId covers relayFetchWithRepair's own retry; cards bring one that also
  // survives the user pressing Send again.
  const identified = { ...payload, requestId: payload.requestId ?? crypto.randomUUID() };
  let sendBody: unknown = targetDir !== undefined ? { ...identified, targetDir } : identified;

  // git-sync (opt-in), switched on per folder: ask about the folder this note goes
  // to, never about the host. Omitted entirely when off.
  const gitSync = await loadGitSync();
  const project = targetDir ?? hostRoot(host);
  const syncing = gitSyncEnabled(gitSync, project);
  if (syncing) {
    sendBody = { ...(sendBody as Record<string, unknown>), gitSync: true, gitSyncFolder: project };
  }

  const requestBody = JSON.stringify(sendBody);
  const sentAt = Date.now();

  let resp: Response;
  try {
    resp = await relayFetchWithRepair(
      host,
      {
        path: '/annotation',
        init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: requestBody },
        targetDir,
      },
      relayDeps,
    );
  } catch (e: unknown) {
    // Never throw to the content script (REL-01)
    return { ok: false, error: errorMessage(e) };
  }

  // 5. Map host response → SfxResponse (200 / 401 / 400 / 413)
  if (resp.ok) {
    // WR-01: validate the host response shape before forwarding to the CS.
    // A host returning 200 with a malformed body (missing file/serial) would
    // produce "sent ✓ undefined" in the chip. Normalize to {ok:false,error}
    // if the shape is wrong so the chip shows a real error instead.
    let body: Partial<AnnotationResponse & { ok: true; file: string; serial: string }>;
    try {
      body = (await resp.json()) as typeof body;
    } catch {
      return { ok: false, error: 'Host returned non-JSON on 200' };
    }
    const { file, serial, syncError } = body as { file?: unknown; serial?: unknown; syncError?: unknown };
    if (typeof file === 'string' && typeof serial === 'string') {
      sfxKnowsNotes.setValue(true).catch(console.error);
      return { ok: true, file, serial, ...(typeof syncError === 'string' ? { syncError } : {}), ...(syncing ? { syncing: sentAt } : {}) };
    }
    return { ok: false, error: 'Malformed host response (missing file/serial)' };
  }

  return { ok: false, error: await describeErrorResponse(resp, host.name) };
}

// ---------------------------------------------------------------------------
// Pin CRUD relay handlers — SW relay for SFX_LIST/EDIT/DELETE_ANNOTATION
// Security (T-06-01, T-06-06): URL derived from chrome.tabs.get(tabId) — NEVER
// from the message body. IDOR guard applied on edit/delete in onMessage switch.
// ---------------------------------------------------------------------------

/** Shape returned by GET /annotations for each pin descriptor */
interface PinDescriptor {
  serial: string;
  mode: 'free' | 'element';
  status: string;
  url: string;
  text: string;
  selector?: string;
  rect?: { x: number; y: number; width: number; height: number };
  note_position?: { x: number; y: number };
  screenshots: string[];
  /** AI reply / commit ref written by the review-notes skill — forwarded verbatim */
  reply?: string;
  fixedIn?: string;
}

type RelayFailure = { ok: false; error: string; reason?: 'unmapped' };

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Shared relay for the pin read/edit/delete/screenshot verbs: re-reads storage
 * (Pitfall 1), derives the URL from the tab — never from the message (T-06-01) —
 * resolves the route, and performs the self-healing fetch. Never throws.
 */
async function relayForTab(
  tabId: number,
  path: string | ((tabUrl: string, folder: string | undefined) => string),
  init: RequestInit,
): Promise<{ ok: true; resp: Response } | RelayFailure> {
  await pullSharedSettings();
  const state = await loadStorageState();
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) {
    return { ok: false, error: 'Cannot determine tab URL' };
  }

  // D-04: origin→folder ▸ origin→host
  const route = resolveFolderAwareRoute(new URL(tab.url).origin, state);
  if (!route.ok) return route;
  const { host, targetDir } = route;
  if (!host.token) {
    return { ok: false, error: `No token set for host "${host.name}" — enter it in the popup` };
  }

  const relPath = typeof path === 'string' ? path : path(tab.url, targetDir ?? hostRoot(host));
  try {
    const resp = await relayFetchWithRepair(
      host,
      { path: withTargetDir(relPath, targetDir), init, targetDir },
      relayDeps,
    );
    if (!resp.ok) return { ok: false, error: await describeErrorResponse(resp, host.name) };
    return { ok: true, resp };
  } catch (e: unknown) {
    return { ok: false, error: errorMessage(e) };
  }
}

async function handleListAnnotations(
  tabId: number,
  scope?: 'all',
  includeDone?: boolean
): Promise<{ ok: true; pins: PinDescriptor[]; unreadable?: number } | { ok: false; error: string }> {
  await pullSharedSettings();
  const { fetchNotes } = await sfxPrefs.getValue();
  const relayed = await relayForTab(
    tabId,
    (tabUrl, folder) =>
      `/annotations?url=${encodeURIComponent(tabUrl)}${scope === 'all' ? '&scope=all' : ''}${includeDone ? '&done=1' : ''}` +
      (folder && gitSyncEnabled(fetchNotes, folder) ? `&fetchFolder=${encodeURIComponent(folder)}` : ''),
    { method: 'GET' },
  );
  if (!relayed.ok) {
    // A fresh, unmapped origin simply has no pins yet — not an error worth a
    // toast on every new site. Pins load once the origin is mapped.
    if (relayed.reason === 'unmapped') return { ok: true, pins: [] };
    return relayed;
  }
  try {
    const body = (await relayed.resp.json()) as { pins: PinDescriptor[]; version?: string; unreadable?: number };
    updateMonitor.hostSeen(body.version).catch(console.error);
    return { ok: true, pins: Array.isArray(body.pins) ? body.pins : [], unreadable: body.unreadable };
  } catch {
    return { ok: false, error: 'Host returned non-JSON on 200' };
  }
}

async function handleEditAnnotation(
  tabId: number,
  serial: string,
  comment: string,
  base?: string
): Promise<{ ok: true } | { ok: false; error?: string; changedTo?: string }> {
  const relayed = await relayForTab(tabId, `/annotation/${encodeURIComponent(serial)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ comment, base }),
  });
  if (!relayed.ok) return relayed;
  // Not saved because the note was changed elsewhere: pass its text on.
  const reply = (await relayed.resp.json().catch(() => null)) as { changedTo?: unknown } | null;
  return typeof reply?.changedTo === 'string' ? { ok: false, changedTo: reply.changedTo } : { ok: true };
}

async function handleDeleteAnnotation(
  tabId: number,
  serial: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const relayed = await relayForTab(tabId, `/annotation/${encodeURIComponent(serial)}`, {
    method: 'DELETE',
  });
  return relayed.ok ? { ok: true } : relayed;
}

/**
 * GET /screenshot relay — fetch a PNG from the host and return it as a base64
 * data-URL. The content script never fetches localhost itself (INVARIANT B).
 */
async function handleGetScreenshot(
  tabId: number,
  serial: string,
  file: string
): Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }> {
  const relayed = await relayForTab(
    tabId,
    `/screenshot?serial=${encodeURIComponent(serial)}&file=${encodeURIComponent(file)}`,
    { method: 'GET' },
  );
  if (!relayed.ok) return relayed;

  const bytes = new Uint8Array(await relayed.resp.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return { ok: true, dataUrl: 'data:image/png;base64,' + btoa(binary) };
}

// ---------------------------------------------------------------------------
// git-sync status probe — SFX_GET_GIT_STATUS (best-effort)
// ---------------------------------------------------------------------------

interface MsgGetGitStatus {
  type: typeof SFX_GET_GIT_STATUS;
  tabId: number;
}

type GitStatusResponse =
  | {
      ok: true;
      gitRepo?: boolean;
      gitSyncStatus?: { ok: boolean; error?: string; waiting?: boolean; unsent?: boolean; at: number } | null;
      /** Missing: the host is too old to fetch. */
      fetchStatus?: { ok: boolean; error?: string; at: number } | null;
      privateFilesWarning?: string;
    }
  | { ok: false; error: string };

/**
 * Ask the host that writes this tab's notes about the folder they go to: is it a
 * git repo, and how did its last sync go. For the popup, and for the page after a Send. On any
 * failure (including a host too old to know the route) the popup shows no hint.
 */
async function handleGetGitStatus(tabId: number): Promise<GitStatusResponse> {
  const relayed = await relayForTab(tabId, '/git-status', { method: 'GET' });
  if (!relayed.ok) return relayed;
  const { gitRepo, gitSyncStatus, fetchStatus, privateFilesWarning } = (await relayed.resp.json()) as {
    gitRepo?: boolean;
    gitSyncStatus?: { ok: boolean; error?: string; waiting?: boolean; unsent?: boolean; at: number } | null;
    fetchStatus?: { ok: boolean; error?: string; at: number } | null;
    privateFilesWarning?: string | null;
  };
  return { ok: true, gitRepo, gitSyncStatus, fetchStatus, privateFilesWarning: privateFilesWarning ?? undefined };
}

// ---------------------------------------------------------------------------
// handlePairNative — obtain token from native host and persist like handleAddHost
// ---------------------------------------------------------------------------

/**
 * ONB-02: Call chrome.runtime.sendNativeMessage to obtain the token from the
 * native host over the OS-level native-messaging channel, then persist it into
 * sfxTokens + sfxRegistry exactly as handleAddHost does.
 *
 * Security (T-09-06): sendNativeMessage is only available to extension service
 * workers and extension pages — web origins and content scripts cannot call it.
 * The pairing channel is structurally inaccessible to arbitrary web origins.
 *
 * Returns { ok: true, name } on success or { ok: false, error } on failure.
 */

const NATIVE_HOST_NAME = 'com.stikfix.host';

/**
 * Core native-messaging token plumbing (shared by PAIR_NATIVE and START_HOST).
 *
 * Sends `{ type:'GET_TOKEN' }` to the native host — optionally with a `root`
 * field so the host reads `<root>/.stikfix-token` / `.stikfix-port` for THAT
 * project instead of its default-configured root. Omitting `root` preserves the
 * original default-config behavior (backward compatible).
 *
 * `liveHost` is the running host the token is for, when known. The token is then
 * stored under THAT host's name and port: the native reply names the project by
 * its folder basename and reads the port from disk, and either can be wrong for
 * a host started with --name or a `.stikfix-port` left by an earlier run.
 *
 * On a valid TOKEN reply it persists token+registry exactly as handleAddHost
 * does AND records the project into sfxRecent, then resolves with the host
 * name/port. All native/parse failures resolve to { ok:false, error } — never
 * throws.
 */
function fetchTokenViaNative(
  root?: string,
  liveHost?: HostEntry
): Promise<{ ok: true; name: string; port: number; token: string } | { ok: false; error: string }> {
  const request: { type: 'GET_TOKEN'; root?: string } = { type: 'GET_TOKEN' };
  // Only attach root when provided — omit for the default-config project so the
  // existing (no-root) pairing path is byte-for-byte unchanged.
  if (typeof root === 'string' && root.length > 0) request.root = root;

  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(
      NATIVE_HOST_NAME,
      request,
      async (response: unknown) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message ?? 'native messaging error' });
          return;
        }

        const r = response as { type?: string; token?: string; port?: number; name?: string; notesDir?: string; error?: string } | null;

        if (!r || r.type !== 'TOKEN' || typeof r.token !== 'string' || typeof r.name !== 'string') {
          // Surface the host's own structured error (e.g. "No .stikfix-token…",
          // "Config not found. Run: npx stikfix init") instead of a generic mask —
          // no silent failures, the user sees exactly what to fix.
          const detail =
            r && r.type === 'ERROR' && typeof r.error === 'string' && r.error.length > 0
              ? r.error
              : 'Unexpected native host response';
          resolve({ ok: false, error: detail });
          return;
        }

        const { token } = r;
        const port = liveHost?.port ?? (typeof r.port === 'number' ? r.port : 0);
        const notesDir = liveHost?.notesDir ?? (typeof r.notesDir === 'string' ? r.notesDir : '');

        // Re-read storage at handler top (Pitfall 1 — MV3 SW globals zeroed after idle)
        const [registry, tokens] = await Promise.all([
          sfxRegistry.getValue(),
          sfxTokens.getValue(),
        ]);

        // Persist — same shape as handleAddHost (ONB-02 / PATTERNS sfxTokens pattern)
        const knownRoot = liveHost?.root ?? root;
        // The native host only knows the folder's own name, which another project may hold.
        const name = liveHost?.name ??
          withRegistryNames(registry, [{ name: r.name, port, notesDir, origins: [], token, root: knownRoot }])[0].name;
        tokens[name] = token;
        registry[name] = {
          ...liveHost, // keep the versions it reported
          name,
          port,
          notesDir,
          // Keep advertised origins: wiping them unroutes the project until the next discovery.
          origins: liveHost?.origins ?? registry[name]?.origins ?? [],
          token,
          ...(knownRoot ? { root: knownRoot } : {}),
        };

        await Promise.all([
          sfxTokens.setValue(tokens),
          sfxRegistry.setValue(registry),
        ]);

        // Recent-projects: record this project as used (Features 3 & 4).
        // Prefer the caller-supplied root; else derive it from notesDir.
        await recordRecent({
          name,
          notesDir,
          root: root && root.length > 0 ? root : rootFromNotesDir(notesDir),
          port: port > 0 ? port : undefined,
        });

        resolve({ ok: true, name, port, token });
      }
    );
  });
}

/**
 * "Start host" in the popup: start the default project's host, or attach to it if it already
 * runs, and pair. The token alone doesn't tell: its file outlives a stopped host.
 */
async function handlePairNative(): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const r = await fetchTokenViaNative();
  if (!r.ok) return r;
  const host = (await sfxRegistry.getValue())[r.name];
  return handleStartHost((host && hostRoot(host)) ?? '');
}

// ---------------------------------------------------------------------------
// autoConnectDiscovered — Feature 2: silently fetch tokens on Chrome start
// ---------------------------------------------------------------------------

/**
 * Feature 2 — after discovery, silently fetch a token for every discovered host
 * that does NOT already have one in sfxTokens, so hosts are fully connected on
 * Chrome start without any popup interaction.
 *
 * For each such host we call the native host with `GET_TOKEN { root }` where
 * root = the host's project root. One failing host never aborts the rest. The
 * result says what is connected and what failed, for the popup. Hosts are paired one at a time because each
 * call read-modify-writes the same storage keys; in parallel, all but the last
 * token would be lost.
 */
async function autoConnectDiscovered(): Promise<ConnectState> {
  const discovered = await refreshHosts();
  const tokens = await sfxTokens.getValue();
  const state: ConnectState = { connected: [] };

  for (const host of discovered) {
    if (tokens[host.name]) {
      state.connected.push(host.name);
      continue;
    }
    const root = hostRoot(host);
    const r = root
      ? await fetchTokenViaNative(root, host)
      : { ok: false as const, error: 'Its project folder is unknown.' };
    if (r.ok) state.connected.push(host.name);
    else state.failed ??= { name: host.name, error: r.error };
  }
  return state;
}

// ---------------------------------------------------------------------------
// handleListRecent — Feature 3: list recent projects
// ---------------------------------------------------------------------------

async function handleListRecent(): Promise<MsgListRecentResponse> {
  // Re-read storage at handler top (Pitfall 1)
  const state = await loadStorageState();
  return { ok: true, recent: state.recent };
}

// ---------------------------------------------------------------------------
// handleStartHost — Feature 4: quick-connect a STOPPED project by root
// ---------------------------------------------------------------------------

const START_HOST_POLL_MS = 600;
const START_HOST_TIMEOUT_MS = 9000;

/** Find the discovered host that serves `root`. */
function findHostForRoot(hosts: HostEntry[], root: string): HostEntry | undefined {
  return hosts.find((h) => samePath(hostRoot(h), root));
}

/**
 * Shared tail for handleStartHost: reconcile a discovered host into the
 * persisted registry (name+origin re-bind, same as refreshHosts) BEFORE
 * fetching the token so a restarted host on a new port binds correctly and
 * keeps any prior token, then fetch+persist the token and record the project.
 */
async function connectFoundHost(
  found: HostEntry,
  root: string
): Promise<{ ok: true; name: string; port: number } | { ok: false; error: string }> {
  const [named] = await saveDiscovered([found]);

  // fetchTokenViaNative handles registry/token persistence and recordRecent.
  const tok = await fetchTokenViaNative(root, named);
  if (!tok.ok) return tok;
  return { ok: true, name: tok.name, port: tok.port };
}

/**
 * Feature 4 — quick-connect a project by root. IDEMPOTENT: works for both
 * stopped and already-running projects without spawning a duplicate host.
 *
 * 1. Validate `root`.
 * 2. Run discovery ONCE. If a host for `root` is already live, SKIP the native
 *    spawn and connect it directly (reconcile + token + record).
 * 3. Otherwise ask the native host to spawn the HTTP host (START_HOST) and poll
 *    discoverHosts() until the host for `root` appears (up to the timeout).
 * 4. Connect the found host (reconcile + fetchTokenViaNative + recordRecent).
 */
async function handleStartHost(
  root: string
): Promise<{ ok: true; name: string; port: number } | { ok: false; error: string }> {
  if (typeof root !== 'string' || root.trim().length === 0) {
    return { ok: false, error: 'A project root is required' };
  }

  // Step 2: is a host for this root ALREADY live? If so, skip the spawn entirely
  // (idempotent quick-connect for a running project — no duplicate host).
  // ONLY the discovery scan is guarded — a connectFoundHost failure (token
  // fetch / storage / reconcile) is a REAL error and must propagate, not be
  // swallowed into a duplicate-host spawn.
  let alreadyLive: HostEntry | undefined;
  try {
    alreadyLive = findHostForRoot(await discoverHosts(), root);
  } catch {
    // Transient scan error — fall through to the spawn+poll path below.
  }
  if (alreadyLive) return await connectFoundHost(alreadyLive, root);

  // Step 3a: no live host — ask the native host to spawn one for `root`.
  const spawn = await new Promise<{ ok: true } | { ok: false; error: string }>((resolve) => {
    chrome.runtime.sendNativeMessage(
      NATIVE_HOST_NAME,
      { type: 'START_HOST', root },
      (response: unknown) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message ?? 'native messaging error' });
          return;
        }
        const r = response as { type?: string; error?: string } | null;
        if (r && r.type === 'ERROR') {
          resolve({ ok: false, error: r.error ?? 'Host failed to start' });
          return;
        }
        // Accept HOST_STARTING (or any non-ERROR frame) as "spawn requested".
        resolve({ ok: true });
      }
    );
  });
  if (!spawn.ok) return spawn;

  // Step 3b: poll discovery until the host for `root` shows up (or timeout).
  const deadline = Date.now() + START_HOST_TIMEOUT_MS;
  let found: HostEntry | undefined;
  while (Date.now() < deadline && !found) {
    await new Promise((r) => setTimeout(r, START_HOST_POLL_MS));
    try {
      found = findHostForRoot(await discoverHosts(), root);
    } catch {
      // transient scan error — keep polling until the deadline
    }
  }

  if (!found) {
    return { ok: false, error: 'Host did not start (timed out)' };
  }

  // Step 4: connect the freshly-started host.
  return connectFoundHost(found, root);
}

// ---------------------------------------------------------------------------
// handlePickFolder — open the OS folder dialog via native host, persist mapping
// ---------------------------------------------------------------------------

/**
 * ONB-04 / D-04: On the first note from an unmapped origin, ask the native host
 * to open an OS folder dialog over the native-messaging channel, then persist
 * the chosen folder as the origin→folder mapping in sfxOriginMap for silent
 * reuse — mirroring the Phase 3 origin→host one-time prompt.
 *
 * Security:
 *  - Origin is derived from chrome.tabs.get(tabId).url (origin-from-tab) — NEVER
 *    from the message body (Phase 3/8 anti-spoof invariant, T-09-15).
 *  - sendNativeMessage is SW-only (T-09-06) — web origins/content scripts cannot
 *    reach the native channel.
 *
 * Returns { ok:true, folder } on success or { ok:false, error } otherwise.
 */
async function handlePickFolder(
  tabId: number
): Promise<{ ok: true; folder: string } | { ok: false; error: string; cancelled?: boolean }> {
  // Derive origin from the tab URL — page cannot spoof this (T-09-15 / T-03-01)
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) {
    return { ok: false, error: 'Cannot determine tab origin (tab has no URL)' };
  }
  const origin = new URL(tab.url).origin;

  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(
      NATIVE_HOST_NAME,
      // WIRE PROTOCOL type — must be the literal the native host dispatches on
      // ('PICK_FOLDER'), NOT the extension-internal SFX_MSG.PICK_FOLDER
      // ('SFX_PICK_FOLDER'). The native host (native-host.ts) checks
      // `m.type === 'PICK_FOLDER'`; sending the SFX_ constant made it fall through
      // to "unknown message → exit 0" so the dialog never opened. Mirrors
      // handlePairNative which correctly sends the literal 'GET_TOKEN'.
      { type: 'PICK_FOLDER', origin },
      async (response: unknown) => {
        // CASE 1: native messaging itself failed → the native host is not
        // installed/reachable. This is NOT a user cancel — tell them to install
        // the host, not to retry the (never-opened) dialog. No `cancelled` flag.
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: 'stikfix host not found — run: npx --yes stikfix@latest init' });
          return;
        }

        const r = response as {
          type?: string;
          origin?: string;
          folder?: string | null;
          error?: string;
        } | null;

        // CASE 2: host returned a structured ERROR frame → host not running /
        // token or config missing. Surface the real host error, not a cancel
        // message. No `cancelled` flag — retrying the dialog won't fix it.
        if (r && r.type === 'ERROR') {
          resolve({ ok: false, error: r.error ?? 'stikfix host error' });
          return;
        }

        // CASE 3: not a valid FOLDER_PICKED frame, or empty/null folder → the
        // user dismissed the dialog (or the pick was invalid). This IS a cancel,
        // so flag it (`cancelled: true`) — UI says to click Send again.
        if (!r || r.type !== 'FOLDER_PICKED' || typeof r.folder !== 'string' || r.folder.length === 0) {
          resolve({ ok: false, error: 'No folder selected', cancelled: true });
          return;
        }

        const folder = r.folder;

        // Re-read sfxOriginMap at handler top (Pitfall 1 — MV3 SW globals zeroed)
        // and persist origin→folder, mirroring the existing origin→host persist
        // (handleSetRoute lines above). Silent reuse thereafter (D-04).
        const originMap = await sfxOriginMap.getValue();
        originMap[origin] = folder;
        await sfxOriginMap.setValue(originMap);

        // Recent-projects: record the picked folder as a used project (Features
        // 3 & 4). The folder IS the project root; notesDir is <folder>/notes
        // (mirrors host convention). Preserve the separator style of `folder`.
        const sep = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
        await recordRecent({
          name: basenameOf(folder),
          root: folder,
          notesDir: `${folder.replace(/[\\/]+$/, '')}${sep}notes`,
          origin,
        });

        resolve({ ok: true, folder });
      }
    );
  });
}

// ---------------------------------------------------------------------------
// handleAddHost — probe a specific port and add it to the registry
// ---------------------------------------------------------------------------

async function handleAddHost(
  port: number
): Promise<{ ok: true; host: HostEntry } | { ok: false; error: string }> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Invalid port' };
  }

  let probed: HostEntry;
  try {
    probed = await probePort(port);
  } catch {
    return { ok: false, error: 'No stikfix host responding on port ' + port };
  }

  // Re-read registry + tokens at handler top (Pitfall 1 — no module-level cache)
  const [registry, tokens] = await Promise.all([
    sfxRegistry.getValue(),
    sfxTokens.getValue(),
  ]);

  const [host] = withRegistryNames(registry, [probed]);
  registry[host.name] = { ...host, token: tokens[host.name] ?? null };
  await sfxRegistry.setValue(registry);

  return { ok: true, host };
}

// ---------------------------------------------------------------------------
// handleRemoveHost — remove a host and all its origin mappings from the registry
// ---------------------------------------------------------------------------

async function handleRemoveHost(
  name: string
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  // Re-read all three stores at handler top (Pitfall 1)
  const [registry, tokens, originMap] = await Promise.all([
    sfxRegistry.getValue(),
    sfxTokens.getValue(),
    sfxOriginMap.getValue(),
  ]);

  delete registry[name];
  delete tokens[name];

  for (const origin of Object.keys(originMap)) {
    if (originMap[origin] === name) {
      delete originMap[origin];
    }
  }

  await Promise.all([
    sfxRegistry.setValue(registry),
    sfxTokens.setValue(tokens),
    sfxOriginMap.setValue(originMap),
  ]);

  return { ok: true, name };
}

// ---------------------------------------------------------------------------
// handleCaptureTab — SW-side handler for SFX_CAPTURE_TAB (Plan 04-03)
// ---------------------------------------------------------------------------

/**
 * Captures the visible viewport of the tab identified by `tabId`.
 *
 * SECURITY (T-04-07 / T-04-09 / INVARIANT B):
 *  - This is the ONLY caller of chrome.tabs.captureVisibleTab in the codebase.
 *  - windowId is derived from chrome.tabs.get(tabId) — NEVER trusted from the
 *    message body (anti-spoof, Pitfall 8).
 */
async function handleCaptureTab(
  tabId: number
): Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.windowId) return { ok: false, error: 'No windowId for tab' };
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    return { ok: true, dataUrl };
  } catch (e: unknown) {
    return { ok: false, error: String(e) };
  }
}

// ---------------------------------------------------------------------------
// Message protocol — SFX_SET_ROUTE (added in Plan 03-02) and SFX_GET_TAB_ID
// ---------------------------------------------------------------------------

// SFX_SET_ROUTE / SFX_GET_TAB_ID are imported from ../lib/types.js (a
// side-effect-free module) so the content script can share these strings
// WITHOUT importing this background module (which would drag SW-only
// onStartup/onInstalled.addListener registrations into the content script
// and crash it on startup).

interface MsgSetRoute {
  type: typeof SFX_SET_ROUTE;
  tabId: number;
  hostName: string;
}

/**
 * SFX_GET_TAB_ID — used by content scripts to discover their own tabId.
 * Content scripts cannot call chrome.tabs.getCurrent(); this message is the
 * standard workaround: the SW reads sender.tab.id and echoes it back.
 * Synchronous response (no `return true` needed — no async work).
 */
interface MsgGetTabId {
  type: typeof SFX_GET_TAB_ID | typeof SFX_DRAFT_TABS;
}

/** The query is left out: an app may have moved on from ?id=1 to ?id=2 in that tab. */
async function handleDraftTabs(asking: chrome.tabs.Tab | undefined): Promise<DraftTabs> {
  const pageOf = (url: string | undefined) => (url ? new URL(url).origin + new URL(url).pathname : null);
  const page = pageOf(asking?.url);
  const { reviewMode } = await sfxPrefs.getValue();
  const others = Object.keys(reviewMode).map(Number).filter((id) => reviewMode[id] && id !== asking?.id);
  const tabs = await Promise.all(others.map((id) => chrome.tabs.get(id).catch(() => null)));
  return {
    tabId: asking?.id,
    busy: tabs.flatMap((tab) => (tab?.id !== undefined && page !== null && pageOf(tab.url) === page ? [tab.id] : [])),
  };
}

// ---------------------------------------------------------------------------
// onMessage router
// ---------------------------------------------------------------------------

/**
 * Single onMessage listener for all SW-bound messages.
 *
 * Pattern 4 / Pitfall 2: every async branch MUST `return true` synchronously
 * so Chrome keeps the channel open for the async sendResponse call.
 */
chrome.runtime.onMessage.addListener(
  (
    msg: SfxMessage | MsgSetRoute | MsgGetTabId | MsgCaptureTab | MsgAddHost | MsgRemoveHost | MsgGetScreenshot | MsgGetGitStatus,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void
  ): true | void => {
    switch (msg.type) {
      case SFX_GET_TAB_ID:
        // Synchronous — sender.tab.id is immediately available
        sendResponse({ tabId: sender.tab?.id ?? null });
        return; // no async, no `return true`
      case SFX_DRAFT_TABS:
        handleDraftTabs(sender.tab)
          .then(sendResponse)
          .catch(() => sendResponse({ tabId: sender.tab?.id, busy: [] }));
        return true;
      case SFX_MSG.REFRESH_HOSTS:
        handleRefreshHosts()
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true; // keep channel open

      case SFX_MSG.ENTER_REVIEW:
        handleEnterReview(msg.tabId)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_MSG.ENTER_ON_ALLOW:
        rememberAskedTab()
          .then(() => sendResponse({ ok: true }))
          .catch((err: unknown) => sendResponse({ ok: false, error: String(err) }));
        return true;

      case SFX_MSG.EXIT_REVIEW:
        handleExitReview(msg.tabId)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_MSG.GET_UPDATE:
        handleGetUpdate()
          .then(sendResponse)
          .catch((err: unknown) => sendResponse({ ok: false, error: String(err) }));
        return true;

      case SFX_MSG.GET_ROUTE:
        handleGetRoute(msg.tabId, msg.origin)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_MSG.SEND_ANNOTATION:
        handleSendAnnotation(msg.tabId, msg.payload)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_SET_ROUTE:
        handleSetRoute(msg.tabId, msg.hostName)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_CAPTURE_TAB: {
        // T-04 IDOR / T-03-01 anti-spoof: a content script may only capture
        // ITS OWN tab. Bind the requested tabId to sender.tab.id (the same
        // trust model SFX_GET_TAB_ID uses) — never trust tabId from the body.
        const reqTabId = (msg as MsgCaptureTab).tabId;
        if (sender.tab?.id == null || sender.tab.id !== reqTabId) {
          sendResponse({ ok: false, error: 'forbidden' });
          return true;
        }
        handleCaptureTab(reqTabId)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true; // MANDATORY — captureVisibleTab is async (Pitfall 1)
      }

      case SFX_MSG.ADD_HOST:
        handleAddHost((msg as MsgAddHost).port)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_MSG.REMOVE_HOST:
        handleRemoveHost((msg as MsgRemoveHost).name)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_MSG.PAIR_NATIVE:
        // ONB-02: SW pairs with native host and persists token+registry.
        // Security (T-09-06): sendNativeMessage is SW-only — web origins cannot trigger this.
        handlePairNative()
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true; // MANDATORY — keep channel open for async response (Pitfall 2)

      case SFX_MSG.PICK_FOLDER:
        // ONB-04 / D-04: open the OS folder dialog via the native host and
        // persist origin→folder. Origin is derived from chrome.tabs.get(tabId)
        // INSIDE handlePickFolder — never from the message body (T-09-15 anti-spoof).
        // Security (T-09-06): sendNativeMessage is SW-only — web origins cannot trigger this.
        handlePickFolder((msg as import('../lib/types.js').MsgPickFolder).tabId)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true; // MANDATORY — keep channel open for async response (Pitfall 2)

      case SFX_LIST_ANNOTATIONS: {
        // T-06-06 IDOR guard: bind requested tabId to sender.tab.id — a page in
        // another tab must not enumerate notes for a URL it does not control
        // (cross-tab info disclosure). Same trust model as capture/edit/delete:
        // never trust tabId from the message body.
        const listMsg = msg as MsgListAnnotations;
        if (sender.tab?.id == null || sender.tab.id !== listMsg.tabId) {
          sendResponse({ ok: false, error: 'forbidden' });
          return true;
        }
        handleListAnnotations(listMsg.tabId, listMsg.scope, listMsg.done)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;
      }

      case SFX_EDIT_ANNOTATION: {
        // T-06-06 IDOR guard: only the tab that owns the note may edit it
        const editMsg = msg as MsgEditAnnotation;
        if (sender.tab?.id == null || sender.tab.id !== editMsg.tabId) {
          sendResponse({ ok: false, error: 'forbidden' });
          return true;
        }
        handleEditAnnotation(editMsg.tabId, editMsg.serial, editMsg.comment, editMsg.base)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;
      }

      case SFX_DELETE_ANNOTATION: {
        // T-06-06 IDOR guard: only the tab that owns the note may delete it
        const delMsg = msg as MsgDeleteAnnotation;
        if (sender.tab?.id == null || sender.tab.id !== delMsg.tabId) {
          sendResponse({ ok: false, error: 'forbidden' });
          return true;
        }
        handleDeleteAnnotation(delMsg.tabId, delMsg.serial)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;
      }

      case SFX_LIST_RECENT:
        // Feature 3: list recent projects for the popup quick-connect UI.
        handleListRecent()
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_START_HOST:
        // Feature 4: launch a stopped project's host and connect it.
        // Security (T-09-06): sendNativeMessage is SW-only — web origins cannot trigger this.
        // msg is narrowed to MsgStartHost by the SfxMessage union — no cast needed.
        handleStartHost(msg.root)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;

      case SFX_GET_GIT_STATUS: {
        // Best-effort probe (see handleGetGitStatus). A page can only ask about its own tab.
        const gsMsg = msg as MsgGetGitStatus;
        handleGetGitStatus(sender.tab?.id ?? gsMsg.tabId)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;
      }

      case SFX_GET_SCREENSHOT: {
        // T-06-06 IDOR guard: only the tab that owns the note may fetch its screenshots
        // tabId bound to sender.tab.id — never trusted from the message body (anti-spoof)
        const shotMsg = msg as MsgGetScreenshot;
        if (sender.tab?.id == null || sender.tab.id !== shotMsg.tabId) {
          sendResponse({ ok: false, error: 'forbidden' });
          return true;
        }
        handleGetScreenshot(shotMsg.tabId, shotMsg.serial, shotMsg.file)
          .then(sendResponse)
          .catch((err: unknown) =>
            sendResponse({ ok: false, error: String(err) })
          );
        return true;
      }

      default:
        // Unknown message type — do not return true (no async response)
        return;
    }
  }
);

// ---------------------------------------------------------------------------
// SW wake events — re-discover on every wake (EXT-10)
// ---------------------------------------------------------------------------

/**
 * On SW startup (Chrome start, extension reload) and install, run discovery
 * so the registry is fresh. This handles the EXT-10 "re-bind by name+origin
 * after port change" requirement without waiting for a user message.
 */
// Feature 2: autoConnectDiscovered runs refreshHosts() (discovery + reconcile,
// EXT-10) and THEN silently fetches tokens for any discovered-but-unpaired host
// so projects are fully connected on Chrome start with no popup interaction.
chrome.runtime.onStartup.addListener(() => {
  autoConnectDiscovered().catch(console.error);
  updateMonitor.check().catch(console.error);
  pruneDrafts(chrome.storage.local as DraftArea, Date.now()).catch(console.error);
});

/** Browsers can report the same installation again, so the page is opened once per profile. */
async function welcome(): Promise<void> {
  if (await sfxWelcomed.getValue()) return;
  await sfxWelcomed.setValue(true);
  await chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  autoConnectDiscovered().catch(console.error);
  if (reason === 'install') welcome().catch(console.error);
  if (reason === 'update') {
    // Whoever updates knows stikfix, so no first-time hint.
    sfxKnowsNotes.setValue(true).then(reviveReviewTabs).catch(console.error);
  }
});

// ---------------------------------------------------------------------------
// Update monitor (lib/update-monitor.ts)
// ---------------------------------------------------------------------------

const UPDATE_ALARM = 'sfx-update-check';
const UPDATE_CHECK_MINUTES = 60;

const updateMonitor = createUpdateMonitor({
  currentVersion: () => chrome.runtime.getManifest().version,
  // Absent in Firefox, which updates add-ons itself.
  askBrowser: async () => chrome.runtime.requestUpdateCheck?.(),
  versionOnDisk: async () => {
    const resp = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    return ((await resp.json()) as { version: string }).version;
  },
  isWriting: async () => (await probeReviewTabs()).some((tab) => tab.ui === 'writing'),
  reload: () => chrome.runtime.reload(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
});

/** Injected into the page: is the review UI there, and is a note or capture open in it? */
function readReviewUi(): 'none' | 'idle' | 'writing' {
  const ui = document.querySelector('sfx-review-ui');
  if (!ui) return 'none';
  return ui.shadowRoot?.querySelector('#sfx-card-textarea, .sfx-draw-overlay, .sfx-cam-scrim')
    ? 'writing'
    : 'idle';
}

/** A tab that is gone or cannot be read has no review UI of ours, so it counts as 'none'. */
async function probeReviewTabs(): Promise<{ tabId: number; ui: 'none' | 'idle' | 'writing' }[]> {
  const { reviewMode } = await sfxPrefs.getValue();
  const tabIds = Object.keys(reviewMode).filter((id) => reviewMode[id]).map(Number);
  return Promise.all(
    tabIds.map(async (tabId) => {
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: readReviewUi });
        return { tabId, ui: res?.result ?? 'none' };
      } catch {
        return { tabId, ui: 'none' as const };
      }
    }),
  );
}

/**
 * After an update the review UI already on a page can no longer reach the extension.
 * Replace it, except where a note is open: that text exists only there.
 */
async function reviveReviewTabs(): Promise<void> {
  for (const { tabId, ui } of await probeReviewTabs()) {
    if (ui !== 'idle') continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => document.querySelector('sfx-review-ui')?.remove(),
      });
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content-scripts/review.js'] });
    } catch {
      // Tab closed meanwhile; a page reload brings the review UI back too.
    }
  }
}

/**
 * For the popup: the newest version a host has heard of, and the newest host itself,
 * each only if it is newer than this extension.
 */
async function handleGetUpdate(): Promise<{ ok: true; newer: string | null; newerHost: string | null; installed?: boolean }> {
  updateMonitor.check().catch(console.error);
  const version = chrome.runtime.getManifest().version;
  const hosts = Object.values(await sfxRegistry.getValue());
  const newest = (versions: (string | undefined)[]) =>
    versions.reduce<string | null>((best, v) => (v && isNewer(v, best ?? version) ? v : best), null);
  const newer = newest(hosts.map((host) => host.latestVersion));
  return {
    ok: true,
    newer,
    newerHost: newest(hosts.map((host) => host.version)),
    installed: hosts.find((host) => host.latestVersion === newer)?.installed,
  };
}

chrome.runtime.onUpdateAvailable.addListener(() => {
  updateMonitor.apply().catch(console.error);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM) updateMonitor.check().catch(console.error);
});

/** Browsers may drop alarms on restart, so this runs whenever the worker starts. */
async function ensureUpdateAlarm(): Promise<void> {
  if (await chrome.alarms.get(UPDATE_ALARM)) return;
  await chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: UPDATE_CHECK_MINUTES });
}

// ---------------------------------------------------------------------------
// Re-inject review UI after a page reload/navigation (pin persistence)
// ---------------------------------------------------------------------------
// When a tab that is in review mode reloads, Chrome destroys the injected
// content script. Re-inject review.js + CSS once the document finishes loading
// so the FAB, chip, and persistent pins reappear WITHOUT the user having to
// exit and re-enter review mode. Best-effort, same posture as handleEnterReview:
// restricted URLs (chrome://, web store) or a tab closed mid-load just no-op.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // Only two signals matter: an in-page URL change (SPA nav) or a finished load.
  // Skip the noisy favicon/title updates so we don't read storage on every event.
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  void (async () => {
    const prefs = await sfxPrefs.getValue();
    if (!prefs.reviewMode[String(tabId)]) return;

    // SPA in-page navigation: the URL changed without a document reload, so the
    // content script (and its pins, scoped to the prior URL) is still alive on
    // the old page's notes. Tell it to re-scope to the new URL. Best-effort:
    // during a hard navigation the old CS may already be gone (sendMessage
    // rejects) and the 'complete' branch below re-injects a fresh one.
    // The message also shows whether the review tools are still running there.
    const alive = await chrome.tabs
      .sendMessage(tabId, { type: SFX_MSG.URL_CHANGED, tabId })
      .then(() => true, () => false);

    // An in-page URL change ends with 'complete' too. Injecting again would replace the
    // running tools and close the note that is being written.
    if (changeInfo.status === 'complete' && !alive) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['content-scripts/review.js'],
        });
        await chrome.scripting.insertCSS({
          target: { tabId },
          files: ['content-scripts/review.css'],
        });
      } catch {
        // Restricted URL or tab gone — ignore (not a regression; best-effort).
      }
    }
  })();
});

export default defineBackground({
  type: 'module',
  main() {
    // Here and not above: WXT's build runs the top of this file with a stand-in for `chrome`
    // that has no commands and no permissions.
    chrome.permissions.onAdded.addListener(({ origins }) => {
      if (origins?.includes('<all_urls>')) enterAfterAllow().catch(console.error);
    });
    chrome.commands.onCommand.addListener((command, tab) => {
      if (command !== 'focus-toolbar' || tab?.id === undefined) return;
      // Not in Review Mode: nobody listens, and there is no toolbar.
      chrome.tabs.sendMessage(tab.id, { type: SFX_MSG.FOCUS_TOOLBAR }).catch(() => undefined);
    });

    // All logic is registered above via chrome.runtime.onMessage.addListener
    // and chrome.runtime.onStartup/onInstalled.
    // WXT also loads this file at build time with a stand-in browser, but runs main()
    // only in the real one, so calls that need a real API belong here.
    ensureUpdateAlarm().catch(console.error);
    // IN-01: gate debug log behind DEV flag to avoid noise in production
    if (import.meta.env.DEV) {
      console.log('stikfix SW loaded');
    }
  },
});
