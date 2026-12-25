/**
 * Single-instance guard probe helper (FIX-SI).
 *
 * Extracted into its own module so tests can import probeExistingHost
 * without triggering the top-level CLI code in index.ts.
 *
 * Builtins only: node:http, node:path. No new dependencies.
 */

import * as http from 'node:http';
import { resolve as resolvePath } from 'node:path';
import { BIND_HOST } from './bind.js';

export interface RunningHost {
  port: number;
  /** Missing if the answer has none. */
  version?: string;
}

/** Windows takes C:\Notes and c:\notes for the same folder. */
export function isSameFolder(a: string, b: string, plat: NodeJS.Platform = process.platform): boolean {
  const same = (path: string) => (plat === 'win32' ? resolvePath(path).toLowerCase() : resolvePath(path));
  return same(a) === same(b);
}

/**
 * Probe an existing host instance on the given port.
 *
 * Returns its port and version if a live stikfix-host is running for the same root,
 * or null if the port is stale / belongs to something else / unreachable.
 *
 * Bounded by a 700 ms timeout. Uses node:http only (builtins, no new deps).
 */
export async function probeExistingHost(root: string, port: number): Promise<RunningHost | null> {
  const host = await probePort(port);
  if (!host || !isSameFolder(host.root, root)) return null;
  return host.version === undefined ? { port } : { port, version: host.version };
}

/** The stikfix host on this port, whatever folder it is for. */
export function probePort(port: number): Promise<(RunningHost & { root: string }) | null> {
  return new Promise((resolve) => {
    const options: http.RequestOptions = {
      hostname: BIND_HOST,
      port,
      path: '/status',
      method: 'GET',
    };

    const req = http.request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve(null);
          return;
        }
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          if (
            body['app'] === 'stikfix' &&
            typeof body['root'] === 'string'
          ) {
            const found = { port, root: body['root'] };
            resolve(typeof body['version'] === 'string' ? { ...found, version: body['version'] } : found);
          } else {
            resolve(null);
          }
        } catch {
          resolve(null);
        }
      });
    });

    // Bounded timeout: destroy socket and resolve null
    req.setTimeout(700, () => {
      req.destroy();
      resolve(null);
    });

    req.on('error', () => {
      resolve(null);
    });

    req.end();
  });
}
