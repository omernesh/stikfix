/**
 * Shared TypeScript types for the stikfix extension.
 * Consumed by: background.ts, popup/main.ts, review.content/index.ts
 *
 * Re-exports AnnotationPayload/ElementContext/Screenshot from the host package
 * (single source of truth — do NOT redefine these interfaces here).
 */

// Re-export host payload types — the extension is a consumer of these shapes.
export type { AnnotationPayload, ElementContext, Screenshot } from '../host/src/types.js';

// ---------------------------------------------------------------------------
// Host registry types
// ---------------------------------------------------------------------------

/**
 * A single discovered stikfix host.
 * Keyed by `name` in the registry (not port — ports change on restart).
 */
export interface HostEntry {
  name: string;
  port: number;
  origins: string[];
  notesDir: string;
  /** null until the host is paired */
  token: string | null;
  /** Absolute project root from /status; absent on entries saved by older versions. */
  root?: string;
  /** The host's own version. */
  version?: string;
  /** Newest published stikfix version the host knows of. */
  latestVersion?: string;
  /** Set up by the Windows installer. Absent when the host is too old to say. */
  installed?: boolean;
  /**
   * Display-only label. Set when a folder-mapped origin is served by another
   * project's host, so the UI names the folder rather than that host.
   */
  displayName?: string;
}

/**
 * A recently-used project (Features 3 & 4). Persisted in sfxRecent so the popup
 * can list projects to quick-connect even when their host is currently stopped.
 * Deduped by `root` (fallback `name`), most-recent-first, capped at 8.
 */
export interface RecentProject {
  name: string;        // host name / basename of root
  notesDir: string;    // notes dir if known ('' if unknown)
  root?: string;       // absolute project root (dirname of notesDir) — required to launch a stopped host
  port?: number;       // last known HTTP port
  origin?: string;     // last origin this project was routed to
  lastUsed: number;    // epoch ms
}

// ---------------------------------------------------------------------------
// Storage state
// ---------------------------------------------------------------------------

/**
 * The full shape of everything the SW reads from chrome.storage.local.
 * The SW re-reads this at the top of every message handler.
 */
export interface StorageState {
  /** host name → HostEntry */
  registry: Record<string, HostEntry>;
  /** host name → token string */
  tokens: Record<string, string>;
  /** origin → host name */
  originMap: Record<string, string>;
  /** extension preferences */
  prefs: { reviewMode: Record<string, boolean>; showHints: boolean };
  /** recently-used projects (most-recent-first, capped at 8) */
  recent: RecentProject[];
}

// ---------------------------------------------------------------------------
// Message protocol (D-02) — content script ↔ service worker
// ---------------------------------------------------------------------------

/**
 * Message-type constants. Uppercase snake, sfx-namespaced.
 * Downstream plans (02/03/04) use these exact strings.
 */
export const SFX_MSG = {
  ENTER_REVIEW: 'SFX_ENTER_REVIEW',
  EXIT_REVIEW: 'SFX_EXIT_REVIEW',
  // The popup is about to ask for the page permission, which closes the popup.
  ENTER_ON_ALLOW: 'SFX_ENTER_ON_ALLOW',
  GET_ROUTE: 'SFX_GET_ROUTE',
  SEND_ANNOTATION: 'SFX_SEND_ANNOTATION',
  REFRESH_HOSTS: 'SFX_REFRESH_HOSTS',
  ADD_HOST: 'SFX_ADD_HOST',
  REMOVE_HOST: 'SFX_REMOVE_HOST',
  // Phase 9 — ONB-02: popup triggers pairing via native messaging (SW-only API)
  PAIR_NATIVE: 'SFX_PAIR_NATIVE',
  // Phase 9 — ONB-04 / D-04: first note on an unmapped origin opens the OS folder
  // dialog via the native host; the SW persists origin→folder for silent reuse.
  PICK_FOLDER: 'SFX_PICK_FOLDER',
  // SPA navigation: the SW detects an in-page URL change (tabs.onUpdated with
  // changeInfo.url, no document reload) on a review-mode tab and notifies the
  // live content script so it can re-scope pins + chip route to the new URL.
  URL_CHANGED: 'SFX_URL_CHANGED',
  // The keyboard shortcut: put the focus on the toolbar of the page.
  FOCUS_TOOLBAR: 'SFX_FOCUS_TOOLBAR',
  // The popup asks for the update state; it also starts a check.
  GET_UPDATE: 'SFX_GET_UPDATE',
} as const;

export type SfxMsgType = (typeof SFX_MSG)[keyof typeof SFX_MSG];

/**
 * Two extra message-type constants used by the content script ↔ SW channel.
 *
 * They live HERE (a side-effect-free module) and NOT in background.ts: the
 * content script imports these strings, and importing from background.ts would
 * drag its top-level SW registrations (chrome.runtime.onStartup/onInstalled/
 * onMessage.addListener) into the content-script bundle, where onStartup is
 * undefined → "Cannot read properties of undefined (reading 'addListener')"
 * crashes the content script on startup.
 */
export const SFX_SET_ROUTE = 'SFX_SET_ROUTE' as const;
export const SFX_GET_TAB_ID = 'SFX_GET_TAB_ID' as const;
/** Which tab is this, and which other tabs are in Review Mode on the same page? */
export const SFX_DRAFT_TABS = 'SFX_DRAFT_TABS' as const;
// Add alongside SFX_SET_ROUTE, SFX_GET_TAB_ID (side-effect-free — see invariant A comment above)
export const SFX_CAPTURE_TAB = 'SFX_CAPTURE_TAB' as const;

export interface MsgCaptureTab {
  type: typeof SFX_CAPTURE_TAB;
  tabId: number;
}

// Phase 6 additions — same side-effect-free constraint (see invariant comment above).
// These live in types.ts (not background.ts) so content scripts can import the string
// constants without dragging in SW registrations (chrome.runtime.onStartup etc.).
export const SFX_LIST_ANNOTATIONS  = 'SFX_LIST_ANNOTATIONS'  as const;
export const SFX_EDIT_ANNOTATION   = 'SFX_EDIT_ANNOTATION'   as const;
export const SFX_DELETE_ANNOTATION = 'SFX_DELETE_ANNOTATION' as const;
export const SFX_GET_SCREENSHOT    = 'SFX_GET_SCREENSHOT'    as const;

// Recent-projects quick-connect (Features 3 & 4) — same side-effect-free
// constraint (see invariant comment above). The popup imports these string
// constants; they MUST NOT live in background.ts (would drag SW registrations
// into the popup/content bundles).
export const SFX_LIST_RECENT = 'SFX_LIST_RECENT' as const;
/** How git sync goes for the project of a tab. */
export const SFX_GET_GIT_STATUS = 'SFX_GET_GIT_STATUS' as const;
export const SFX_START_HOST  = 'SFX_START_HOST'  as const;

export interface MsgListAnnotations {
  type: typeof SFX_LIST_ANNOTATIONS;
  tabId: number;
  /** 'all' = skip URL filtering, return notes for ALL pages in the mapped folder */
  scope?: 'all';
  /** true = include archived (*.read.md / status:read) notes (panel-only opt-in) */
  done?: boolean;
  // pageUrl derived from chrome.tabs.get(tabId) in SW — NEVER from message body (anti-spoof)
}

export interface MsgEditAnnotation {
  type: typeof SFX_EDIT_ANNOTATION;
  tabId: number;
  serial: string;
  comment: string;
  /** The note's text when the edit began. */
  base?: string;
}

export interface MsgDeleteAnnotation {
  type: typeof SFX_DELETE_ANNOTATION;
  tabId: number;
  serial: string;
}

export interface MsgGetScreenshot {
  type: typeof SFX_GET_SCREENSHOT;
  tabId: number;
  serial: string;
  file: string;  // plain PNG basename — host validates confinement (T-06-02)
}

// Feature 3 — list recent projects for the popup quick-connect UI.
// Response: { ok:true, recent: RecentProject[] }. Which of them run: the REFRESH_HOSTS reply.
export interface MsgListRecent {
  type: typeof SFX_LIST_RECENT;
}

// Feature 4 — launch a STOPPED project's host and connect it.
// Response: { ok:true, name, port } or { ok:false, error }.
export interface MsgStartHost {
  type: typeof SFX_START_HOST;
  root: string;  // absolute project root to launch the host for
}

// ---------------------------------------------------------------------------
// Discriminated union for all SW-bound messages
// ---------------------------------------------------------------------------

export interface MsgEnterReview {
  type: typeof SFX_MSG.ENTER_REVIEW;
  tabId: number;
  origin: string;
}

export interface MsgEnterOnAllow {
  type: typeof SFX_MSG.ENTER_ON_ALLOW;
}

export interface MsgExitReview {
  type: typeof SFX_MSG.EXIT_REVIEW;
  tabId: number;
}

export interface MsgGetRoute {
  type: typeof SFX_MSG.GET_ROUTE;
  tabId: number;
  origin: string;
}

export interface MsgSendAnnotation {
  type: typeof SFX_MSG.SEND_ANNOTATION;
  tabId: number;
  payload: import('../host/src/types.js').AnnotationPayload;
}

export interface MsgRefreshHosts {
  type: typeof SFX_MSG.REFRESH_HOSTS;
}

export interface MsgAddHost {
  type: typeof SFX_MSG.ADD_HOST;
  port: number;
}

export interface MsgRemoveHost {
  type: typeof SFX_MSG.REMOVE_HOST;
  name: string;
}

export interface MsgPairNative {
  type: typeof SFX_MSG.PAIR_NATIVE;
}

export interface MsgPickFolder {
  type: typeof SFX_MSG.PICK_FOLDER;
  tabId: number;
  // origin is derived from chrome.tabs.get(tabId) in the SW — NEVER from the
  // message body (Phase 3/8 anti-spoof invariant).
}

/** Discriminated union of all messages the SW handles */
export type SfxMessage =
  | MsgEnterReview
  | MsgEnterOnAllow
  | MsgExitReview
  | MsgGetRoute
  | MsgSendAnnotation
  | MsgRefreshHosts
  | MsgAddHost
  | MsgRemoveHost
  | MsgListAnnotations
  | MsgEditAnnotation
  | MsgDeleteAnnotation
  | MsgGetScreenshot
  | MsgPairNative
  | MsgPickFolder
  | MsgListRecent
  | MsgStartHost
  | { type: typeof SFX_MSG.GET_UPDATE };

// ---------------------------------------------------------------------------
// Response shapes
// ---------------------------------------------------------------------------

export type SfxResponse<T = Record<string, unknown>> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Launch-capability guard + named response shapes
// ---------------------------------------------------------------------------

/** True when this recent project has a root and can be launched/connected via SFX_START_HOST. */
export function isLaunchable(p: RecentProject): p is RecentProject & { root: string } {
  return typeof p.root === 'string' && p.root.length > 0;
}

/** Response shape for SFX_LIST_RECENT (single source of truth — SW + popup + chip). */
export type MsgListRecentResponse = SfxResponse<{ recent: RecentProject[] }>;
