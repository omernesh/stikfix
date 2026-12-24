/**
 * Self-healing relay to the localhost host. Used ONLY by the service worker
 * (the sole localhost client); all I/O is injected so it runs under node:test.
 */

import { findLiveHost } from './host-match.js';
import type { HostEntry } from './types.js';

export interface RelayDeps {
  fetchImpl: typeof fetch;
  /** Scan the port range for live hosts. */
  discover: () => Promise<HostEntry[]>;
  /** Persist the hosts just discovered; returns them under their stored names. */
  saveDiscovered: (discovered: HostEntry[]) => Promise<HostEntry[]>;
  loadTokens: () => Promise<Record<string, string>>;
  /** Re-pair with THIS live host over native messaging; returns its current token. */
  fetchToken: (host: HostEntry) => Promise<{ ok: true; token: string } | { ok: false; error: string }>;
}

export interface RelayRequest {
  /** Everything after `http://127.0.0.1:PORT` — the port may change on retry. */
  path: string;
  init: RequestInit;
  /** Set for folder-mapped origins: any live host may then serve the request. */
  targetDir?: string;
}

/** Nobody answers. Only one place starts a stopped host from the browser: the popup's project list. */
export const HOST_DOWN =
  'The stikfix host is not running. Click the stikfix icon in the browser, then your project, and try again.';

/**
 * Send a request to `host`, with at most one recovery of each kind:
 *
 *  1. The fetch REJECTS (host restarted on another port, or is down): rediscover
 *     the project's host and retry there. No live host → HOST_DOWN.
 *
 *  2. HTTP 401: either the token is stale, or the cached port now belongs to a
 *     DIFFERENT project's host. Rediscover who should serve this request, fetch
 *     that host's own token, and retry there (issue #2).
 *
 * Throws an Error with a user-facing message when recovery is impossible;
 * otherwise resolves with the host's Response (any status).
 */
export async function relayFetchWithRepair(
  host: HostEntry,
  req: RelayRequest,
  deps: RelayDeps,
): Promise<Response> {
  const send = (port: number, token: string): Promise<Response> => {
    // Port 0 = "last known port was taken over by another host" (reconcileRegistry).
    if (port <= 0) return Promise.reject(new Error(`no known port for "${host.name}"`));
    // Call through a local so the browser's fetch is not invoked with `deps` as `this`.
    const { fetchImpl } = deps;
    return fetchImpl(`http://127.0.0.1:${port}${req.path}`, {
      ...req.init,
      headers: { ...(req.init.headers as Record<string, string> | undefined), 'X-Stikfix-Token': token },
    });
  };

  let live: HostEntry | null = null;
  let resp: Response;
  try {
    resp = await send(host.port, host.token ?? '');
  } catch {
    live = await relocate();
    if (!live) throw new Error(HOST_DOWN);
    const tokens = await deps.loadTokens();
    try {
      resp = await send(live.port, tokens[live.name] ?? '');
    } catch {
      throw new Error(HOST_DOWN);
    }
  }
  if (resp.status !== 401) return resp;

  live ??= await relocate();
  if (!live) {
    throw new Error(
      `The stikfix host for "${host.name}" is not running (another project answered on its port). ` +
        'Start it from the stikfix popup, then Send again.',
    );
  }
  const fresh = await deps.fetchToken(live);
  if (!fresh.ok) {
    throw new Error(`Could not re-pair with the stikfix host "${live.name}": ${fresh.error}`);
  }
  try {
    return await send(live.port, fresh.token);
  } catch {
    throw new Error(HOST_DOWN);
  }

  async function relocate(): Promise<HostEntry | null> {
    const discovered = await deps.discover();
    if (discovered.length === 0) return null;
    return findLiveHost(await deps.saveDiscovered(discovered), host, req.targetDir);
  }
}

/** User-facing error for a non-2xx host response. */
export async function describeErrorResponse(resp: Response, hostName: string): Promise<string> {
  if (resp.status === 401) {
    return (
      `The stikfix host "${hostName}" rejected the pairing token, even after re-pairing. ` +
      'Restart the host, then Send again.'
    );
  }
  try {
    const body = (await resp.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error.length > 0) return body.error;
  } catch {
    // Body is not JSON — fall through to the status code.
  }
  return `HTTP ${resp.status}`;
}
