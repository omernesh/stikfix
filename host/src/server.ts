/**
 * HTTP server factory for stikfix-host.
 * D-05/HOST-10: CORS + Access-Control-Allow-Private-Network for browser extensions only
 * D-06/HOST-04: GET /status no-token, no secrets
 * D-05/HOST-05: POST /annotation token-gated via checkToken
 * D-04/HOST-11: readBody 12 MB cap -> 413; JSON.parse -> 400
 * D-03/HOST-06: withSerialLock(getNextSerial + writeNote) for atomic serial assignment
 * Pitfall 6: setCorsHeaders called at top of handler — before any response write
 */

import * as http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, basename, dirname, relative } from 'node:path';
import { VERSION, ensureNotesDir } from './config.js';
import { privateFilesWarning } from './private-files.js';
import { SentNotes, sendKey } from './sent-notes.js';
import { checkToken, readBody, isInsideDir } from './security.js';
import { withSerialLock, getNextSerial } from './serial.js';
import { writeNote } from './write-note.js';
import { listAnnotations, editNote, deleteNote } from './read-note.js';
import { validateChosenFolder } from './validate-folder.js';
import { isGitRepo, checkGitSyncStatus, fetchNotesIfDue, getLastFetchStatus, gitSyncNote, recordSkippedSync, NOT_A_GIT_REPO } from './git-sync.js';
import { getUpdateState } from './update-check.js';
import type { Config, AnnotationPayload } from './types.js';

// ---------------------------------------------------------------------------
// Per-request notes-dir resolution (D-04 — targetDir support)
// ---------------------------------------------------------------------------

/**
 * Marker error mapped to HTTP 400 by every handler. Thrown by resolveNotesDir
 * when a supplied targetDir fails validation — so an invalid/system targetDir
 * NEVER results in a write outside the validated folder (T-09-14b).
 */
class InvalidTargetDirError extends Error {
  statusCode = 400;
  constructor() {
    super('Invalid target folder');
    this.name = 'InvalidTargetDirError';
  }
}

/**
 * Resolve the notes directory for a single request (D-04).
 *
 * Security (T-09-14b): every targetDir is RE-VALIDATED here, server-side, on
 * EVERY request via the shared validateChosenFolder (absolute + exists +
 * isDirectory + system-dir deny-list). A valid targetDir confines the write to
 * <validated>/notes (created on demand). This extends the Phase 8 "confined
 * writes" invariant from a single --root to any user-chosen, validated folder.
 *
 * Back-compat: when targetDir is absent/empty, returns cfg.notesDir UNCHANGED —
 * the existing --root flow is byte-for-byte identical to today (no regression).
 *
 * @throws InvalidTargetDirError (→ HTTP 400) when a non-empty targetDir is invalid.
 */
function resolveNotesDir(cfg: Config, targetDir?: string, create = true): string {
  if (typeof targetDir === 'string' && targetDir.length > 0) {
    const valid = validateChosenFolder(targetDir);
    if (!valid) throw new InvalidTargetDirError();
    const dir = join(valid, 'notes');
    if (create) ensureNotesDir(dir);
    return dir;
  }
  // No targetDir → identical behavior to today (back-compat / --root default).
  return cfg.notesDir;
}

/** Same folder? `relative` ignores case on Windows only. */
function isSameFolder(a: string, b: string): boolean {
  return a !== '' && relative(a, b) === '';
}

/** The project folder that owns `notesDir` (as returned by resolveNotesDir). */
function projectOf(cfg: Config, notesDir: string): string {
  return notesDir === cfg.notesDir ? cfg.root : dirname(notesDir);
}

// ---------------------------------------------------------------------------
// CORS helpers (Pattern 4)
// ---------------------------------------------------------------------------

/**
 * Let browser extensions — and nobody else — read responses. Without the header
 * the browser hides the answer from the page that asked, so a web page cannot
 * learn the project's path or name from /status. The stikfix service worker is
 * the only browser client; local tools (tray, doctor, launcher) ignore CORS.
 * Called before any writeHead/end (Pitfall 6).
 */
function setCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  res.setHeader('Vary', 'Origin');
  const { origin } = req.headers;
  if (origin === undefined || !/^(chrome|moz)-extension:\/\//.test(origin)) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

/**
 * Add OPTIONS preflight-specific headers (called after setCorsHeaders for OPTIONS requests).
 */
function setPreflightHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  setCorsHeaders(req, res);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Stikfix-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
}

/**
 * True when the request names this computer. A site can point its own domain at
 * 127.0.0.1 (DNS rebinding) and then counts as same-origin, where CORS does not
 * apply — but its requests still carry that domain in the Host header.
 */
function isLocalHostHeader(host: string | undefined): boolean {
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host ?? '');
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

/** Send a JSON response. CORS headers are already set by the dispatcher (Pitfall 6). */
function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** An error a handler throws to produce a specific HTTP status. */
function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

/** Map a thrown error to a JSON response; `statusCode` 4xx/5xx is honored, else 500. */
function sendError(res: http.ServerResponse, e: unknown): void {
  if (res.headersSent) return;
  const err = e as { statusCode?: number; message?: string };
  const code = err?.statusCode;
  const status = typeof code === 'number' && code >= 400 && code < 600 ? code : 500;
  sendJson(res, status, { ok: false, error: err?.message ?? 'internal error' });
}

/** Read and parse a JSON body: 413 over the cap (HOST-11), 400 when unreadable or invalid. */
async function readJson<T>(req: http.IncomingMessage): Promise<T> {
  let raw: string;
  try {
    raw = await readBody(req);
  } catch (e: unknown) {
    const err = e as { statusCode?: number; message?: string };
    throw httpError(err.statusCode === 413 ? 413 : 400, err.message ?? 'read error');
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw httpError(400, 'invalid JSON');
  }
}

/** Query parameters of the request URL. */
function queryOf(req: http.IncomingMessage): URLSearchParams {
  return new URL(req.url ?? '/', 'http://x').searchParams;
}

// ---------------------------------------------------------------------------
// Route handlers — errors are thrown; the dispatcher maps them to responses.
// Every handler except /status runs only after the token check.
// ---------------------------------------------------------------------------

async function handleStatus(res: http.ServerResponse, cfg: Config): Promise<void> {
  sendJson(res, 200, {
    app: 'stikfix',
    version: VERSION,
    name: cfg.name,
    root: cfg.root,
    notesDir: cfg.notesDir,
    origins: cfg.origins,
    // git-sync surface (shared contract): is cfg.root a git work tree, and the
    // result of the most recent git-sync attempt (null if none yet).
    gitRepo: await isGitRepo(cfg.root),
    gitSyncStatus: await checkGitSyncStatus(cfg.root),
    // Set while the token/port files are committed to the project's repo.
    privateFilesWarning: await privateFilesWarning(cfg.root),
    // Host auto-update surface (public, non-secret): whether a newer release is
    // available and where to get it. Consumed by the tray for 1-click apply.
    update: { ...getUpdateState(), installed: cfg.installed === true },
  });
}

function handleOptions(req: http.IncomingMessage, res: http.ServerResponse): void {
  setPreflightHeaders(req, res);
  res.writeHead(204);
  res.end();
}

/** WR-02: check every field buildFrontmatter/buildNoteBody dereference unconditionally. */
function isValidPayload(p: AnnotationPayload | null): p is AnnotationPayload {
  return (
    !!p &&
    (p.mode === 'free' || p.mode === 'element') &&
    typeof p.comment === 'string' &&
    !!p.page &&
    typeof p.page.url === 'string' &&
    typeof p.page.title === 'string' &&
    !!p.viewport &&
    typeof p.viewport.width === 'number' &&
    typeof p.viewport.height === 'number' &&
    typeof p.viewport.devicePixelRatio === 'number'
  );
}

async function handleAnnotation(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cfg: Config,
  sent: SentNotes
): Promise<void> {
  const payload = await readJson<AnnotationPayload | null>(req);
  if (!isValidPayload(payload)) throw httpError(400, 'invalid payload');

  // Resolved before the lock, so an invalid targetDir burns no serial and writes
  // nothing. targetDir is routing-only — never persisted into the note.
  const { targetDir } = payload as { targetDir?: string };
  const notesDir = resolveNotesDir(cfg, targetDir);

  // Serial assignment + write are atomic under the lock (D-03 / Pitfall 3).
  // The repeat check is inside it too: a retry can arrive while the first is written.
  const key = sendKey(notesDir, payload);
  let serialNum = 0;
  const { file, serial } = await withSerialLock(async () => {
    const earlier = sent.find(key);
    if (earlier) return earlier;
    serialNum = getNextSerial(notesDir);
    const note = await writeNote(notesDir, payload, serialNum);
    await sent.remember(key, note);
    return note;
  });

  // git-sync (opt-in) runs in the project that OWNS the note: for a folder-mapped
  // note that is the target folder, not this host's own root.
  // The host's own --git-sync setting speaks for its own project only.
  const syncRoot = projectOf(cfg, notesDir);
  const enabledHere = typeof payload.gitSyncFolder === 'string' && isSameFolder(payload.gitSyncFolder, syncRoot);
  const doSync = (payload.gitSync === true && enabledHere) || (cfg.gitSync === true && notesDir === cfg.notesDir);
  const skipped =
    payload.gitSync !== true || doSync ? undefined
    : payload.gitSyncFolder === undefined ? 'Not synced: update the stikfix extension, then turn on "Sync notes to git" for this folder'
    : `Not synced: git sync is on for ${String(payload.gitSyncFolder)}, but this note went to ${syncRoot}`;
  if (skipped) recordSkippedSync(syncRoot, skipped);
  // This note's sync has not run yet, so report how the previous one went — the
  // only chance to tell the user that notes are piling up on this computer.
  const previous = doSync ? await checkGitSyncStatus(syncRoot) : null;
  const syncError = skipped ?? (previous && !previous.ok && previous.error !== NOT_A_GIT_REPO ? previous.error : undefined);
  sendJson(res, 200, { ok: true, file, serial, ...(syncError ? { syncError } : {}) });

  // AFTER the 200, outside the lock, and fire-and-forget so Send stays instant.
  // serialNum 0 = a repeat; the first attempt already synced this note.
  if (doSync && serialNum > 0) {
    void gitSyncNote({ root: syncRoot, notesDir, serial: serialNum }).catch(() => {});
  }
}

/**
 * GET /annotations?url=<page-url>[&scope=all][&done=1][&targetDir=][&fetchFolder=]
 * Notes whose URL path matches the page (D-02); scope=all lists every page's
 * notes, done=1 includes archived ones. fetchFolder is the project folder for which
 * "Fetch teammates' notes" is on: like gitSyncFolder, it must be the notes' own folder.
 * What the fetch brings is in one of the next answers.
 */
async function handleListAnnotations(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cfg: Config,
): Promise<void> {
  const params = queryOf(req);
  const notesDir = resolveNotesDir(cfg, params.get('targetDir') ?? undefined);
  let unreadable = 0;
  const pins = listAnnotations(notesDir, params.get('url') ?? '', {
    allUrls: params.get('scope') === 'all',
    includeDone: params.get('done') === '1',
    onUnreadable: () => unreadable++,
  });
  const root = projectOf(cfg, notesDir);
  if (isSameFolder(params.get('fetchFolder') ?? '', root)) void fetchNotesIfDue({ root, notesDir });
  sendJson(res, 200, { ok: true, version: VERSION, pins, ...(unreadable > 0 ? { unreadable } : {}) });
}

/**
 * GET /git-status[?targetDir=] — git facts for the project a note would go to.
 * /status covers only this host's own project; one host can serve several.
 */
async function handleGitStatus(req: http.IncomingMessage, res: http.ServerResponse, cfg: Config): Promise<void> {
  const notesDir = resolveNotesDir(cfg, queryOf(req).get('targetDir') ?? undefined, false);
  const root = projectOf(cfg, notesDir);
  sendJson(res, 200, {
    ok: true,
    gitRepo: await isGitRepo(root),
    gitSyncStatus: await checkGitSyncStatus(root, notesDir),
    fetchStatus: getLastFetchStatus(root),
    // The token and port files are this host's, in its own project.
    privateFilesWarning: await privateFilesWarning(cfg.root),
  });
}

/** PUT /annotation/<serial> — replace the comment in place and re-mark the note unread. */
async function handleEditAnnotation(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cfg: Config,
  serial: string,
): Promise<void> {
  const parsed = await readJson<{ comment?: unknown; base?: unknown } | null>(req);
  // Without this check a missing comment would blank the note.
  if (typeof parsed?.comment !== 'string') throw httpError(400, 'invalid payload');
  const { comment, base } = parsed;
  if (base !== undefined && typeof base !== 'string') throw httpError(400, 'invalid payload');
  const notesDir = resolveNotesDir(cfg, queryOf(req).get('targetDir') ?? undefined);
  // Locked, so that two tabs saving at once cannot both see the old text.
  const { changedTo } = await withSerialLock(() => editNote(notesDir, serial, comment, base));
  sendJson(res, 200, changedTo === undefined ? { ok: true } : { ok: false, changedTo });
}

/** DELETE /annotation/<serial> — remove the .md file and its +N.png screenshots (D-05/D-06). */
async function handleDeleteAnnotation(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cfg: Config,
  serial: string,
): Promise<void> {
  const notesDir = resolveNotesDir(cfg, queryOf(req).get('targetDir') ?? undefined);
  await deleteNote(notesDir, serial);
  sendJson(res, 200, { ok: true });
}

/**
 * GET /screenshot?serial=<serial>&file=<basename.png>
 *
 * Path-traversal guard (T-06-02): `file` must be a plain .png basename starting
 * with the note's serial, and the joined path must stay inside the notes dir.
 */
async function handleGetScreenshot(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cfg: Config,
): Promise<void> {
  const params = queryOf(req);
  const serial = params.get('serial') ?? '';
  const file = params.get('file') ?? '';

  if (
    !serial ||
    !file ||
    file.includes('/') ||
    file.includes('\\') ||
    file.includes('..') ||
    !file.startsWith(serial) || // ties file to the specific note serial
    !file.endsWith('.png')
  ) {
    throw httpError(400, 'invalid file parameter');
  }

  const notesDir = resolveNotesDir(cfg, params.get('targetDir') ?? undefined);
  const resolved = join(notesDir, basename(file));
  if (!isInsideDir(notesDir, resolved)) throw httpError(403, 'forbidden');

  let bytes: Buffer;
  try {
    bytes = await readFile(resolved);
  } catch {
    throw httpError(404, 'not found');
  }
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(bytes.length) });
  res.end(bytes);
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

async function dispatch(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cfg: Config, sent: SentNotes): Promise<void> {
  if (!isLocalHostHeader(req.headers.host)) throw httpError(403, 'forbidden');
  const method = req.method ?? 'GET';
  // WR-01: match on the path only, so /status?x=1 still routes
  const path = (req.url ?? '/').split('?', 1)[0];

  if (method === 'OPTIONS') return handleOptions(req, res);
  if (method === 'GET' && path === '/status') return handleStatus(res, cfg);

  const serial = path.startsWith('/annotation/') ? path.slice('/annotation/'.length) : null;
  const handler =
    method === 'POST' && path === '/annotation' ? () => handleAnnotation(req, res, cfg, sent)
    : method === 'GET' && path === '/annotations' ? () => handleListAnnotations(req, res, cfg)
    : method === 'GET' && path === '/git-status' ? () => handleGitStatus(req, res, cfg)
    : method === 'GET' && path === '/screenshot' ? () => handleGetScreenshot(req, res, cfg)
    : method === 'PUT' && serial !== null ? () => handleEditAnnotation(req, res, cfg, serial)
    : method === 'DELETE' && serial !== null ? () => handleDeleteAnnotation(req, res, cfg, serial)
    : null;
  if (!handler) throw httpError(404, 'not found');

  // Token gate (HOST-05 / T-06-04) — every route above except /status, in one place.
  if (!checkToken(req, cfg.token)) throw httpError(401, 'unauthorized');
  return handler();
}

// ---------------------------------------------------------------------------
// Server factory (D-01: createHostServer — does NOT call listen)
// ---------------------------------------------------------------------------

/**
 * Create the configured http.Server. Does NOT call server.listen — index.ts owns
 * port binding (Pattern 1).
 */
export function createHostServer(cfg: Config): http.Server {
  const sent = new SentNotes(cfg.root);
  return http.createServer((req, res) => {
    // CORS first, so every response — errors included — carries it (Pitfall 6).
    setCorsHeaders(req, res);
    dispatch(req, res, cfg, sent).catch((e: unknown) => sendError(res, e));
  });
}
