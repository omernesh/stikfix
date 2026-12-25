/**
 * Tests for the single-instance guard (FIX-SI). state-files.test.ts runs the real host.
 *
 * FIX-SI: probeExistingHost resolves { port } when a live stikfix-host responds
 *         on that port for the same root; resolves null for a stale port (no server).
 *
 * Conventions:
 *  - node:test, node:assert/strict — matches existing host test patterns
 *  - Ephemeral port 0 for any throwaway probe server (avoids EADDRINUSE)
 *  - Temp dirs cleaned up in test.after()
 *  - Does NOT bind 39240 or run the real CLI
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { probeExistingHost } from '../src/probe.js';

// ---------------------------------------------------------------------------
// FIX-SI: probeExistingHost
// ---------------------------------------------------------------------------

describe('probeExistingHost — single-instance guard (FIX-SI)', () => {
  let tmpRoot: string;
  let mockServer: http.Server;
  let mockPort: number;

  before(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'sfx-probe-test-'));

    // Spin a throwaway server on ephemeral port 0 that returns /status JSON
    mockServer = http.createServer((req, res) => {
      const path = (req.url ?? '/').split('?', 1)[0];
      if (req.method === 'GET' && path === '/status') {
        const body = JSON.stringify({
          app: 'stikfix',
          version: '0.0.0-test',
          name: 'test-root',
          root: tmpRoot,
          notesDir: join(tmpRoot, 'notes'),
          origins: [],
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(body);
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    await new Promise<void>((resolve, reject) => {
      mockServer.once('error', reject);
      mockServer.listen(0, '127.0.0.1', resolve);
    });

    mockPort = (mockServer.address() as AddressInfo).port;
  });

  after(async () => {
    await new Promise<void>((res) => mockServer.close(() => res()));
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  test('FIX-SI: resolves { port } when server is live and root matches', async () => {
    const result = await probeExistingHost(tmpRoot, mockPort);
    assert.notEqual(result, null, 'Expected truthy result for live matching server');
    assert.strictEqual(result!.port, mockPort);
  });

  test('FIX-SI: resolves null when no server is listening (stale port)', async () => {
    // Use a port that has no server — pick a high ephemeral port unlikely to be occupied
    // We ask the OS for a free port by briefly binding then closing
    const freePort = await new Promise<number>((resolve, reject) => {
      const s = http.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as AddressInfo).port;
        s.close(() => resolve(p));
      });
    });

    // Port is now closed — probe should return null
    const result = await probeExistingHost(tmpRoot, freePort);
    assert.strictEqual(result, null, 'Expected null for stale/closed port');
  });

  test('FIX-SI: resolves null when server responds with wrong root', async () => {
    // Spin a second server that returns a different root
    const otherRoot = mkdtempSync(join(tmpdir(), 'sfx-other-root-'));
    const wrongServer = http.createServer((req, res) => {
      const path = (req.url ?? '/').split('?', 1)[0];
      if (req.method === 'GET' && path === '/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ app: 'stikfix', root: otherRoot }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    let wrongPort: number;
    await new Promise<void>((resolve, reject) => {
      wrongServer.once('error', reject);
      wrongServer.listen(0, '127.0.0.1', resolve);
    });
    wrongPort = (wrongServer.address() as AddressInfo).port;

    try {
      // Probe for tmpRoot but server claims a different root
      const result = await probeExistingHost(tmpRoot, wrongPort);
      assert.strictEqual(result, null, 'Expected null — root mismatch');
    } finally {
      await new Promise<void>((res) => wrongServer.close(() => res()));
      rmSync(otherRoot, { recursive: true, force: true });
    }
  });

  test('FIX-SI: resolves null when server responds with wrong app name', async () => {
    const wrongAppServer = http.createServer((req, res) => {
      const path = (req.url ?? '/').split('?', 1)[0];
      if (req.method === 'GET' && path === '/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ app: 'something-else', root: tmpRoot }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    let wrongAppPort: number;
    await new Promise<void>((resolve, reject) => {
      wrongAppServer.once('error', reject);
      wrongAppServer.listen(0, '127.0.0.1', resolve);
    });
    wrongAppPort = (wrongAppServer.address() as AddressInfo).port;

    try {
      const result = await probeExistingHost(tmpRoot, wrongAppPort);
      assert.strictEqual(result, null, 'Expected null — app name mismatch');
    } finally {
      await new Promise<void>((res) => wrongAppServer.close(() => res()));
    }
  });
});

