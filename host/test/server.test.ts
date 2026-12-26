/**
 * Integration tests for stikfix-host server.ts.
 * Covers HOST-01..05, HOST-10 (status, token gate, write-to-disk, CORS preflight, 127.0.0.1 binding).
 * Phase 6 extension: HOST-14/15/16 (GET /annotations, PUT /annotation/<serial>, DELETE /annotation/<serial>).
 * Pattern 12: uses node:test lifecycle hooks, node:assert/strict.
 * Research Validation Architecture: HOST-04, HOST-05, HOST-10 coverage via real bound server.
 */

import { describe, before, after, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { gitSyncNote } from '../src/git-sync.js';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { STABLE_EXTENSION_ID } from '../src/extension-id.js';
import { createHostServer } from '../src/server.js';
import { resolveConfig, ensureNotesDir } from '../src/config.js';
import type { Config } from '../src/types.js';
import * as http from 'node:http';

// ---------------------------------------------------------------------------
// Test fixture helpers
// ---------------------------------------------------------------------------

const TEST_TOKEN = 'test-token-fixed-abcdef1234567890';

const EXTENSION_ORIGIN = `chrome-extension://${STABLE_EXTENSION_ID}`;

interface TestFixture {
  cfg: Config;
  server: http.Server;
  baseUrl: string;
  tmpRoot: string;
}

function buildFixture(): TestFixture {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'sfx-server-test-'));
  const cfg = resolveConfig({
    root: tmpRoot,
    token: TEST_TOKEN,
  });
  ensureNotesDir(cfg.notesDir);
  const server = createHostServer(cfg);
  return { cfg, server, baseUrl: '', tmpRoot };
}

function listenFixture(fixture: TestFixture): Promise<string> {
  return new Promise((resolve, reject) => {
    fixture.server.once('error', reject);
    fixture.server.listen(0, '127.0.0.1', () => {
      const addr = fixture.server.address() as AddressInfo;
      fixture.baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve(fixture.baseUrl);
    });
  });
}

function closeFixture(fixture: TestFixture): Promise<void> {
  return new Promise((resolve, reject) => {
    fixture.server.close((err) => {
      rmSync(fixture.tmpRoot, { recursive: true, force: true });
      if (err) reject(err);
      else resolve();
    });
  });
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('stikfix-host server integration', () => {
  let fixture: TestFixture;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);
  });

  after(async () => {
    await closeFixture(fixture);
  });

  // -------------------------------------------------------------------------
  // T-02-bind: 127.0.0.1 only (HOST-02 / acceptance #10)
  // -------------------------------------------------------------------------
  it('server.address().address is 127.0.0.1', () => {
    const addr = fixture.server.address() as AddressInfo;
    assert.equal(addr.address, '127.0.0.1');
  });

  // -------------------------------------------------------------------------
  // GET /status (HOST-04, D-06)
  // -------------------------------------------------------------------------
  it('GET /status returns 200 with correct shape and no token', async () => {
    const res = await fetch(`${fixture.baseUrl}/status`);
    assert.equal(res.status, 200);

    const body = await res.json() as Record<string, unknown>;
    assert.equal(body['app'], 'stikfix');
    assert.equal(typeof body['version'], 'string');
    assert.equal(body['name'], fixture.cfg.name);
    assert.equal(body['notesDir'], fixture.cfg.notesDir);
    assert.deepEqual(body['origins'], fixture.cfg.origins);

    // T-02-info-status: token must NOT appear in /status response
    assert.equal(body['token'], undefined);

    // The popup names the way to update that fits: not from the installer here.
    assert.equal((body['update'] as Record<string, unknown>)['installed'], false);
  });

  // -------------------------------------------------------------------------
  // POST /annotation — no token (HOST-05)
  // -------------------------------------------------------------------------
  it('POST /annotation without token returns 401 {ok:false}', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'free', comment: 'test' }),
    });
    assert.equal(res.status, 401);

    const body = await res.json() as Record<string, unknown>;
    assert.equal(body['ok'], false);
    assert.equal(typeof body['error'], 'string');
  });

  // -------------------------------------------------------------------------
  // POST /annotation — wrong token (HOST-05)
  // -------------------------------------------------------------------------
  it('POST /annotation with wrong token returns 401', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': 'wrong-token-value-that-does-not-match',
      },
      body: JSON.stringify({ mode: 'free', comment: 'test' }),
    });
    assert.equal(res.status, 401);
  });

  // -------------------------------------------------------------------------
  // POST /annotation — valid token + free-mode payload writes .md (HOST-07)
  // -------------------------------------------------------------------------
  it('POST /annotation with valid token writes .md file and returns {ok:true,file,serial}', async () => {
    const payload = {
      mode: 'free',
      comment: 'Integration test note',
      page: {
        url: 'http://localhost:5173/test',
        title: 'Test Page',
      },
      viewport: {
        width: 1280,
        height: 800,
        devicePixelRatio: 1,
      },
    };

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': TEST_TOKEN,
      },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 200);

    const body = await res.json() as { ok: boolean; file: string; serial: string };
    assert.equal(body.ok, true);
    assert.equal(typeof body.file, 'string');
    assert.equal(typeof body.serial, 'string');

    // Verify the .md file was actually written to disk (HOST-07)
    assert.ok(existsSync(body.file), `Expected .md file to exist at: ${body.file}`);
  });

  // -------------------------------------------------------------------------
  // OPTIONS preflight (HOST-10, D-05)
  // -------------------------------------------------------------------------
  it('OPTIONS /annotation returns 204 with CORS headers echoing Origin', async () => {
    const testOrigin = EXTENSION_ORIGIN;
    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'OPTIONS',
      headers: {
        'Origin': testOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, X-Stikfix-Token',
      },
    });

    assert.equal(res.status, 204);

    // CORS echo-origin (Pattern 4)
    assert.equal(res.headers.get('access-control-allow-origin'), testOrigin);

    // Must allow the token header
    const allowedHeaders = res.headers.get('access-control-allow-headers') ?? '';
    assert.ok(
      allowedHeaders.toLowerCase().includes('x-stikfix-token'),
      `Expected Access-Control-Allow-Headers to include X-Stikfix-Token, got: ${allowedHeaders}`
    );
  });

  // -------------------------------------------------------------------------
  // Web pages must not read the host's answers (project path and name)
  // -------------------------------------------------------------------------
  for (const origin of ['https://example.com', 'http://localhost:5173', 'null']) {
    it(`a page at ${origin} gets no permission to read /status`, async () => {
      const res = await fetch(`${fixture.baseUrl}/status`, { headers: { Origin: origin } });
      assert.equal(res.headers.get('access-control-allow-origin'), null);
      assert.equal(res.headers.get('access-control-allow-private-network'), null);
    });
  }

  it('Firefox and local tools can still read /status', async () => {
    const firefox = 'moz-extension://0f0e0d0c-0b0a-4a0b-8c0d-0e0f00010203';
    const res = await fetch(`${fixture.baseUrl}/status`, { headers: { Origin: firefox } });
    assert.equal(res.headers.get('access-control-allow-origin'), firefox);
    const tool = await fetch(`${fixture.baseUrl}/status`);
    assert.equal(((await tool.json()) as { root: string }).root, fixture.cfg.root);
  });

  it('a domain pointed at 127.0.0.1 is refused, localhost is not (DNS rebinding)', async () => {
    const { port } = fixture.server.address() as AddressInfo;
    const statusFor = (host: string) => new Promise<number>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/status', headers: { Host: host } }, (r) => {
        r.resume();
        resolve(r.statusCode ?? 0);
      }).on('error', reject);
    });
    assert.equal(await statusFor(`evil.example:${port}`), 403);
    assert.equal(await statusFor(`127.0.0.1.evil.example:${port}`), 403);
    assert.equal(await statusFor(`localhost:${port}`), 200);
  });

  // -------------------------------------------------------------------------
  // CORS headers on error responses (T-02-cors-readable / Pitfall 6)
  // -------------------------------------------------------------------------
  it('401 response includes CORS Allow-Origin header so browser can read error body', async () => {
    const testOrigin = EXTENSION_ORIGIN;
    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': testOrigin,
      },
      body: JSON.stringify({ mode: 'free', comment: 'test' }),
    });

    assert.equal(res.status, 401);
    assert.equal(res.headers.get('access-control-allow-origin'), testOrigin);
  });

  // -------------------------------------------------------------------------
  // The same note sent twice (lost reply) is written once
  // -------------------------------------------------------------------------
  describe('repeated sends', () => {
    const post = async (extra: Record<string, unknown>, url = fixture.baseUrl) => {
      const res = await fetch(`${url}/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
        body: JSON.stringify({
          mode: 'free', comment: 'repeat me', page: { url: 'http://localhost/r', title: 'r' },
          viewport: { width: 1, height: 1, devicePixelRatio: 1 }, ...extra,
        }),
      });
      return { status: res.status, ...((await res.json()) as { file?: string; serial?: string }) };
    };

    it('returns the first result, also when both arrive together', async () => {
      const [a, b] = await Promise.all([post({ requestId: 'r1' }), post({ requestId: 'r1' })]);
      const c = await post({ requestId: 'r1' });
      assert.equal(a.status, 200);
      assert.ok(a.file);
      assert.equal(b.file, a.file);
      assert.deepEqual(c, a);
      assert.ok(!readFileSync(a.file, 'utf8').includes('r1'), 'the id is not written to the note');
    });

    it('text changed between attempts is written, not dropped', async () => {
      const a = await post({ requestId: 'r2' });
      const b = await post({ requestId: 'r2', comment: 'repeat me, with more' });
      assert.notEqual(b.file, a.file);
    });

    it('a screenshot replaced between attempts is written; the same one is not repeated', async () => {
      const shot = (tail: string) => ({
        requestId: 'r4', screenshots: [{ kind: '+1', mime: 'image/png', dataUrl: `data:image/png;base64,iVBORw0KGgo${tail}` }],
      });
      const [a, same, replaced] = [await post(shot('=')), await post(shot('=')), await post(shot('AAAA='))];
      assert.equal(a.status, 200);
      assert.equal(same.file, a.file);
      assert.equal(replaced.status, 200);
      assert.notEqual(replaced.file, a.file);
    });

    it('a failed attempt is not remembered', async () => {
      const shot = (dataUrl: string) => ({ requestId: 'r3', screenshots: [{ kind: '+1', mime: 'image/png', dataUrl }] });
      assert.equal((await post(shot('data:image/png;base64,AAAA'))).status, 400);
      assert.equal((await post(shot('data:image/png;base64,iVBORw0KGgo='))).status, 200);
    });

    it('an element note is not repeated because its own screenshot looks different now', async () => {
      const element = (tail: string, more: object[] = []) => ({
        requestId: 'r5', mode: 'element', element: { selector: '#a' },
        screenshots: [{ kind: '+1', mime: 'image/png', dataUrl: `data:image/png;base64,iVBORw0KGgo${tail}`, rect: { x: 1, y: 1, width: 1, height: 1 } }, ...more],
      });
      const a = await post(element('='));
      assert.equal(a.status, 200);
      assert.equal((await post(element('AAAA='))).file, a.file);
      const byHand = [{ kind: '+2', mime: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }];
      assert.notEqual((await post(element('=', byHand))).file, a.file);
    });

    it('an element note without its own screenshot: one taken by hand counts, although it is +1 then', async () => {
      const element = (...tails: string[]) => ({
        requestId: 'r7', mode: 'element', element: { selector: '#a' },
        screenshots: tails.map((tail, i) => ({ kind: `+${i + 1}`, mime: 'image/png', dataUrl: `data:image/png;base64,iVBORw0KGgo${tail}` })),
      });
      const none = await post(element());
      const added = await post(element('='));
      const replaced = await post(element('AAAA='));
      assert.equal(new Set([none.file, added.file, replaced.file]).size, 3);
      assert.equal((await post(element('AAAA='))).file, replaced.file);
    });

    it('a restarted host still knows what was sent; a deleted note is written again', async () => {
      const a = await post({ requestId: 'r6' });
      const again = createHostServer(fixture.cfg);
      await new Promise<void>((done) => again.listen(0, '127.0.0.1', done));
      try {
        const url = `http://127.0.0.1:${(again.address() as AddressInfo).port}`;
        assert.equal((await post({ requestId: 'r6' }, url)).file, a.file);
        rmSync(a.file!);
        const b = await post({ requestId: 'r6' }, url);
        assert.equal(b.status, 200);
        assert.ok(existsSync(b.file!));
      } finally {
        again.close();
      }
    });

    it('identical notes without an id (older extension) are both written', async () => {
      assert.notEqual((await post({})).file, (await post({})).file);
    });
  });

  // -------------------------------------------------------------------------
  // POST /annotation — malformed JSON -> 400
  // -------------------------------------------------------------------------
  it('POST /annotation with malformed JSON returns 400', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': TEST_TOKEN,
      },
      body: 'this is not json {{{',
    });

    assert.equal(res.status, 400);
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, false);
  });

  // -------------------------------------------------------------------------
  // Unknown route -> 404
  // -------------------------------------------------------------------------
  it('GET /unknown returns 404 {ok:false}', async () => {
    const res = await fetch(`${fixture.baseUrl}/unknown`);
    assert.equal(res.status, 404);
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, false);
  });

  // -------------------------------------------------------------------------
  // WR-02: missing required payload fields → 400 {ok:false,error:'invalid payload'}
  // -------------------------------------------------------------------------
  it('WR-02: POST /annotation with empty body {} and valid token returns 400 invalid payload', async () => {
    const { readdirSync } = await import('node:fs');
    const beforeFiles = readdirSync(fixture.cfg.notesDir);

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': TEST_TOKEN,
      },
      body: JSON.stringify({}),
    });

    assert.equal(res.status, 400);
    const body = await res.json() as { ok: boolean; error: string };
    assert.equal(body.ok, false);
    assert.equal(body.error, 'invalid payload');

    // No files should be written
    const afterFiles = readdirSync(fixture.cfg.notesDir);
    assert.deepEqual(afterFiles.sort(), beforeFiles.sort(), 'No files should be created for invalid payload (WR-02)');
  });

  // -------------------------------------------------------------------------
  // CR-02 regression: bad screenshot dataUrl → 400, NO partial on-disk state
  // -------------------------------------------------------------------------
  it('CR-02: POST /annotation with non-PNG screenshot dataUrl returns 400 and leaves no .md or .png on disk', async () => {
    const { readdirSync } = await import('node:fs');

    // Snapshot files already in notesDir before the request
    const beforeFiles = readdirSync(fixture.cfg.notesDir);

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': TEST_TOKEN,
      },
      body: JSON.stringify({
        mode: 'free',
        comment: 'bad screenshot test',
        page: { url: 'http://localhost:5173/', title: 'Test' },
        viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
        screenshots: [
          // dataUrl lacks the data:image/png;base64, prefix → should fail with 400
          { kind: 'page', mime: 'image/png', dataUrl: 'data:image/jpeg;base64,/9j/abc123' },
        ],
      }),
    });

    // Must be 400, not 500
    assert.equal(res.status, 400);
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, false);

    // No new files must have been written to notesDir
    const afterFiles = readdirSync(fixture.cfg.notesDir);
    assert.deepEqual(
      afterFiles.sort(),
      beforeFiles.sort(),
      'No files should be created in notesDir on a bad-screenshot request (CR-02)'
    );
  });
});

// ---------------------------------------------------------------------------
// Phase 6: GET /annotations, PUT /annotation/<serial>, DELETE /annotation/<serial>
// HOST-14, HOST-15, HOST-16
// ---------------------------------------------------------------------------

/** Build a minimal frontmatter .md fixture */
function writeMdFixture(
  notesDir: string,
  filename: string,
  fm: Record<string, string | number | string[]>,
  body: string
): void {
  const fmLines = ['---'];
  for (const [k, v] of Object.entries(fm)) {
    if (Array.isArray(v)) {
      fmLines.push(`${k}: []`);
    } else if (typeof v === 'number') {
      fmLines.push(`${k}: ${v}`);
    } else {
      fmLines.push(`${k}: ${JSON.stringify(v)}`);
    }
  }
  fmLines.push('---');
  const content = fmLines.join('\n') + '\n' + body + '\n';
  writeFileSync(join(notesDir, filename), content, 'utf8');
}

describe('Phase 6: GET /annotations route (HOST-14)', () => {
  let fixture: TestFixture;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);

    // Seed two notes: one matching, one not
    writeMdFixture(
      fixture.cfg.notesDir,
      '0001-20260603-100000.md',
      {
        id: 1, mode: 'free', url: 'http://localhost:5173/page',
        status: 'unread', screenshots: [],
      },
      'Free note text'
    );
    writeMdFixture(
      fixture.cfg.notesDir,
      '0002-20260603-100000.md',
      {
        id: 2, mode: 'element', url: 'http://localhost:5173/other',
        status: 'unread', screenshots: [],
      },
      'Other page note'
    );
  });

  after(async () => { await closeFixture(fixture); });

  it('GET /annotations without token returns 401 (T-06-04)', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotations?url=${encodeURIComponent('http://localhost:5173/page')}`);
    assert.equal(res.status, 401);
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, false);
  });

  it('GET /annotations with valid token returns 200 and JSON array (HOST-14)', async () => {
    const pageUrl = 'http://localhost:5173/page';
    const res = await fetch(`${fixture.baseUrl}/annotations?url=${encodeURIComponent(pageUrl)}`, {
      headers: { 'X-Stikfix-Token': TEST_TOKEN },
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean; pins: unknown[] };
    assert.equal(body.ok, true);
    assert.ok(Array.isArray(body.pins), 'pins should be an array');
    assert.equal(body.pins.length, 1, 'should return only path-matching notes');
  });

  it('GET /annotations includes CORS headers on 200 response', async () => {
    const pageUrl = 'http://localhost:5173/page';
    const res = await fetch(`${fixture.baseUrl}/annotations?url=${encodeURIComponent(pageUrl)}`, {
      headers: { 'X-Stikfix-Token': TEST_TOKEN, 'Origin': EXTENSION_ORIGIN },
    });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('access-control-allow-origin'), 'should have CORS header');
  });

  it('OPTIONS preflight includes PUT and DELETE in Access-Control-Allow-Methods (Pitfall 4)', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotations`, {
      method: 'OPTIONS',
      headers: { 'Origin': EXTENSION_ORIGIN, 'Access-Control-Request-Method': 'GET' },
    });
    assert.equal(res.status, 204);
    const methods = res.headers.get('access-control-allow-methods') ?? '';
    assert.ok(methods.includes('PUT'), `Expected PUT in Allow-Methods, got: ${methods}`);
    assert.ok(methods.includes('DELETE'), `Expected DELETE in Allow-Methods, got: ${methods}`);
  });
});

describe('Phase 6: PUT /annotation/<serial> route (HOST-15)', () => {
  let fixture: TestFixture;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);

    // Seed a note to edit
    writeMdFixture(
      fixture.cfg.notesDir,
      '0001-20260603-100000.md',
      {
        id: 1, mode: 'free', url: 'http://localhost:5173/page',
        status: 'read', screenshots: [],
      },
      'Original comment'
    );
  });

  after(async () => { await closeFixture(fixture); });

  it('PUT /annotation/<serial> without token returns 401', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotation/0001`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment: 'New text' }),
    });
    assert.equal(res.status, 401);
  });

  it('PUT /annotation/<serial> with unknown serial returns 404', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotation/9999`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': TEST_TOKEN,
      },
      body: JSON.stringify({ comment: 'new text' }),
    });
    assert.equal(res.status, 404);
  });

  it('refuses an edit that began with another text, and says what the note says now (#39)', async () => {
    const path = join(fixture.cfg.notesDir, '0002-20260603-100000.md');
    writeMdFixture(fixture.cfg.notesDir, '0002-20260603-100000.md',
      { id: 2, mode: 'free', url: 'http://localhost:5173/page', status: 'flagged', screenshots: [] }, 'by the agent\r\nline 2');
    const put = async (body: object) => {
      const res = await fetch(`${fixture.baseUrl}/annotation/0002`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const before = readFileSync(path, 'utf8');
    assert.deepEqual(await put({ comment: 'mine', base: 'old' }),
      { status: 200, body: { ok: false, changedTo: 'by the agent\nline 2' } });
    assert.equal(readFileSync(path, 'utf8'), before);
    assert.equal((await put({ comment: 'mine', base: 7 })).status, 400);

    // Two tabs that began with the same text: only the first is saved.
    const [one, two] = await Promise.all(['one', 'two'].map((comment) => put({ comment, base: 'by the agent\nline 2' })));
    assert.deepEqual([one.body, two.body], [{ ok: true }, { ok: false, changedTo: 'one' }]);
    // Saving once more on top of the text that was shown replaces it.
    assert.deepEqual((await put({ comment: 'two', base: 'one' })).body, { ok: true });
    // A repeated save of the same text is no conflict.
    assert.deepEqual((await put({ comment: 'two', base: 'one' })).body, { ok: true });
    assert.match(readFileSync(path, 'utf8'), /\ntwo\n/);
    // Extensions up to 1.8.0 send no base.
    assert.deepEqual((await put({ comment: 'three' })).body, { ok: true });
    rmSync(path);
  });

  it('PUT /annotation/<serial> with valid token + body returns 200 and updates file', async () => {
    const newComment = 'Updated comment text for the note';
    const res = await fetch(`${fixture.baseUrl}/annotation/0001`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': TEST_TOKEN,
      },
      body: JSON.stringify({ comment: newComment }),
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, true);

    // Verify file was updated
    const { readFileSync } = await import('node:fs');
    const content = readFileSync(join(fixture.cfg.notesDir, '0001-20260603-100000.md'), 'utf8');
    assert.ok(content.includes(newComment), 'file body should contain the new comment');
    assert.ok(content.includes('status: unread'), 'status should be re-marked unread');
  });

  it('PUT /annotation/<serial> without a comment is a 400 and leaves the note alone', async () => {
    const { readFileSync } = await import('node:fs');
    const file = join(fixture.cfg.notesDir, '0001-20260603-100000.md');
    const before = readFileSync(file, 'utf8');
    for (const body of ['{}', 'null', '{"comment":5}']) {
      const res = await fetch(`${fixture.baseUrl}/annotation/0001`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
        body,
      });
      assert.equal(res.status, 400, body);
    }
    assert.equal(readFileSync(file, 'utf8'), before);
  });

  it('PUT /annotation/<serial> with >12MB body is rejected (HOST-11/T-06-03)', async () => {
    // The client must be able to READ the 413 — a connection reset would show up
    // as "host unreachable" and hide the real reason.
    const bigBody = JSON.stringify({ comment: 'x'.repeat(13 * 1024 * 1024) });
    const res = await fetch(`${fixture.baseUrl}/annotation/0001`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
      body: bigBody,
    });
    assert.equal(res.status, 413);
  });
});

describe('Phase 6: DELETE /annotation/<serial> route (HOST-16)', () => {
  let fixture: TestFixture;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);

    // Seed a note to delete
    writeMdFixture(
      fixture.cfg.notesDir,
      '0001-20260603-100000.md',
      {
        id: 1, mode: 'free', url: 'http://localhost:5173/page',
        status: 'unread', screenshots: [],
      },
      'Note to delete'
    );
  });

  after(async () => { await closeFixture(fixture); });

  it('DELETE /annotation/<serial> without token returns 401', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotation/0001`, {
      method: 'DELETE',
    });
    assert.equal(res.status, 401);
  });

  it('DELETE /annotation/<serial> with unknown serial returns 404', async () => {
    const res = await fetch(`${fixture.baseUrl}/annotation/9999`, {
      method: 'DELETE',
      headers: { 'X-Stikfix-Token': TEST_TOKEN },
    });
    assert.equal(res.status, 404);
  });

  it('DELETE /annotation/<serial> with valid token returns 200 and removes .md', async () => {
    const mdPath = join(fixture.cfg.notesDir, '0001-20260603-100000.md');
    assert.ok(existsSync(mdPath), 'fixture .md should exist before delete');

    const res = await fetch(`${fixture.baseUrl}/annotation/0001`, {
      method: 'DELETE',
      headers: { 'X-Stikfix-Token': TEST_TOKEN },
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, true);

    assert.ok(!existsSync(mdPath), '.md should be removed after DELETE');
  });
});

// ---------------------------------------------------------------------------
// D-02 / REL-02 / SC-2: 10 concurrent POST /annotation serial-integrity
// Proves withSerialLock serialises getNextSerial+writeNote so no two concurrent
// POSTs produce the same serial and no serial is skipped.
// ---------------------------------------------------------------------------

describe('concurrent POST /annotation serial integrity (REL-02/SC-2)', () => {
  let fixture: TestFixture;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);
  });

  after(async () => { await closeFixture(fixture); });

  it('10 concurrent POST /annotation yield serials 0001-0010 with no gaps/dupes (REL-02/SC-2)', async () => {
    const post = (i: number) =>
      fetch(`${fixture.baseUrl}/annotation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stikfix-Token': TEST_TOKEN,
        },
        body: JSON.stringify({
          mode: 'free',
          comment: `concurrent note ${i}`,
          page: { url: 'http://localhost:5173/c', title: 'Concurrent Test' },
          viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
        }),
      }).then(r => r.json() as Promise<{ ok: boolean; file: string; serial: string }>);

    // Construct all 10 fetch promises before awaiting any — real concurrency
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => post(i)));

    // All 10 must succeed
    for (const r of results) {
      assert.equal(r.ok, true, `Expected ok:true but got ${JSON.stringify(r)}`);
    }

    // Sorted serials must be exactly 0001..0010 — no gaps, no duplicates
    const serials = results.map(r => r.serial).sort();
    assert.deepEqual(
      serials,
      ['0001', '0002', '0003', '0004', '0005', '0006', '0007', '0008', '0009', '0010'],
      `Serial integrity failed — got: ${serials.join(', ')}`
    );

    // Exactly 10 distinct .md files on disk — no gaps, no phantom writes
    const { readdirSync } = await import('node:fs');
    const mdFiles = readdirSync(fixture.cfg.notesDir).filter(f => /^\d{4}-.*\.md$/.test(f));
    assert.equal(mdFiles.length, 10, `Expected 10 .md files, found ${mdFiles.length}: ${mdFiles.join(', ')}`);
  });
});

// ---------------------------------------------------------------------------
// D-04 / REL-03 / SC-3: POST /annotation payload-size backstop
// Proves host enforces 12 MB cap: 11.9 MB succeeds, 12 MB+1 is rejected.
// ---------------------------------------------------------------------------

describe('POST /annotation payload-size backstop (REL-03/SC-3)', () => {
  let fixture: TestFixture;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);
  });

  after(async () => { await closeFixture(fixture); });

  it('POST /annotation with ~11.9 MB body succeeds (200 ok:true)', async () => {
    // Build a valid free-mode payload whose JSON encodes to just under 12 MB.
    // The outer shell (without the comment value) is ~140 bytes; pad the comment
    // with ASCII 'A' so the total JSON is ~11.9 MB.
    const TARGET_BYTES = Math.floor(11.9 * 1024 * 1024);
    const outerShell = JSON.stringify({
      mode: 'free',
      comment: '',
      page: { url: 'http://localhost:5173/test', title: 'Test Page' },
      viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
    });
    // Pad = target - (shell length - 2 empty-comment chars that stay) = target - (shell.length)
    // shell already includes the two empty-comment quotes; we replace '' with the padded string
    const padding = TARGET_BYTES - outerShell.length;
    const comment = 'A'.repeat(Math.max(0, padding));
    const payload = JSON.stringify({
      mode: 'free',
      comment,
      page: { url: 'http://localhost:5173/test', title: 'Test Page' },
      viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
    });

    // Confirm the body is below the 12 MB cap
    assert.ok(
      new TextEncoder().encode(payload).length < 12 * 1024 * 1024,
      `11.9 MB test body unexpectedly >= 12 MB (${new TextEncoder().encode(payload).length} bytes)`
    );

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stikfix-Token': TEST_TOKEN,
      },
      body: payload,
    });

    assert.equal(res.status, 200, `Expected 200 for 11.9 MB body, got ${res.status}`);
    const body = await res.json() as { ok: boolean; file: string; serial: string };
    assert.equal(body.ok, true, `Expected ok:true for 11.9 MB body, got ${JSON.stringify(body)}`);
  });

  it('POST /annotation with >12 MB body is rejected with a readable 413 (REL-03/SC-3)', async () => {
    // Build a >12 MB JSON body via chunked string construction (no single giant allocation).
    // Use a comment padded to make total JSON just over 12 MB + 1 byte.
    const MAX_BODY = 12 * 1024 * 1024;
    const outerShell = JSON.stringify({
      mode: 'free',
      comment: '',
      page: { url: 'http://localhost:5173/test', title: 'Test Page' },
      viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
    });
    // Need comment length such that total JSON > MAX_BODY
    const neededComment = MAX_BODY - outerShell.length + 2; // +2: exceed by at least 2 bytes
    // Build comment from 64 KB chunks to avoid one giant allocation
    const CHUNK = 'A'.repeat(64 * 1024);
    const commentChunks: string[] = [];
    let built = 0;
    while (built < neededComment) {
      const toAdd = Math.min(CHUNK.length, neededComment - built);
      commentChunks.push(CHUNK.slice(0, toAdd));
      built += toAdd;
    }
    const bigComment = commentChunks.join('');
    const bigBody = JSON.stringify({
      mode: 'free',
      comment: bigComment,
      page: { url: 'http://localhost:5173/test', title: 'Test Page' },
      viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
    });

    // Confirm the body exceeds the 12 MB cap
    assert.ok(
      new TextEncoder().encode(bigBody).length > MAX_BODY,
      `oversize test body unexpectedly <= 12 MB`
    );

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
      body: bigBody,
    });
    assert.equal(res.status, 413);
  });
});

// ---------------------------------------------------------------------------
// FIX-1: GET /screenshot route — token-gated PNG file serve
// ---------------------------------------------------------------------------

// Minimal 1×1 transparent PNG (67 bytes, valid magic + IHDR + IDAT + IEND)
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const TINY_PNG_BUF = Buffer.from(TINY_PNG_B64, 'base64');

describe('FIX-1: GET /screenshot route', () => {
  let fixture: TestFixture;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);

    // Write a tiny 1×1 PNG into notesDir named like a real screenshot
    writeFileSync(join(fixture.cfg.notesDir, '0001-20260601-120000+1.png'), TINY_PNG_BUF);
  });

  after(async () => { await closeFixture(fixture); });

  it('GET /screenshot without token returns 401 (T-06-04)', async () => {
    const res = await fetch(
      `${fixture.baseUrl}/screenshot?serial=0001&file=0001-20260601-120000%2B1.png`
    );
    assert.equal(res.status, 401);
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, false);
  });

  it('GET /screenshot with valid token returns 200 image/png (FIX-1)', async () => {
    const res = await fetch(
      `${fixture.baseUrl}/screenshot?serial=0001&file=${encodeURIComponent('0001-20260601-120000+1.png')}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN } }
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(buf, TINY_PNG_BUF, 'response bytes must match the file on disk');
  });

  it('GET /screenshot rejects missing file with 404', async () => {
    const res = await fetch(
      `${fixture.baseUrl}/screenshot?serial=0001&file=${encodeURIComponent('0001-20260601-120000+9.png')}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN } }
    );
    assert.equal(res.status, 404);
  });

  it('GET /screenshot rejects traversal in file param with 400 (T-06-02)', async () => {
    const res = await fetch(
      `${fixture.baseUrl}/screenshot?serial=0001&file=${encodeURIComponent('../secret.png')}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN } }
    );
    assert.equal(res.status, 400);
  });

  it('GET /screenshot rejects file that does not start with serial (T-06-02)', async () => {
    const res = await fetch(
      `${fixture.baseUrl}/screenshot?serial=0001&file=${encodeURIComponent('9999-other+1.png')}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN } }
    );
    assert.equal(res.status, 400);
  });

  it('GET /screenshot rejects non-PNG file extension (T-06-02)', async () => {
    const res = await fetch(
      `${fixture.baseUrl}/screenshot?serial=0001&file=${encodeURIComponent('0001-20260601-120000.jpg')}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN } }
    );
    assert.equal(res.status, 400);
  });

  it('GET /screenshot includes CORS headers (Pitfall 6)', async () => {
    const res = await fetch(
      `${fixture.baseUrl}/screenshot?serial=0001&file=${encodeURIComponent('0001-20260601-120000+1.png')}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN, 'Origin': EXTENSION_ORIGIN } }
    );
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('access-control-allow-origin'), 'should have CORS header');
  });
});

// ---------------------------------------------------------------------------
// D-04 / 09-05: optional per-request targetDir on annotation endpoints
// Proves the host writes/reads/lists for any VALIDATED per-request folder and
// confines writes to <targetDir>/notes; an invalid/system targetDir → 400; an
// absent targetDir → cfg.notesDir (back-compat / no regression).
// ---------------------------------------------------------------------------

describe('D-04: optional targetDir on annotation endpoints (09-05)', () => {
  let fixture: TestFixture;
  let targetRoot: string;

  before(async () => {
    fixture = buildFixture();
    await listenFixture(fixture);
    // A fresh, real directory OUTSIDE cfg.notesDir to act as a chosen folder.
    targetRoot = mkdtempSync(join(tmpdir(), 'sfx-targetdir-test-'));
  });

  after(async () => {
    rmSync(targetRoot, { recursive: true, force: true });
    await closeFixture(fixture);
  });

  const freePayload = (comment: string, targetDir?: string) => ({
    mode: 'free',
    comment,
    page: { url: 'http://localhost:5173/td', title: 'TargetDir Test' },
    viewport: { width: 1280, height: 800, devicePixelRatio: 1 },
    ...(targetDir !== undefined ? { targetDir } : {}),
  });

  it("sync stays in the folder it was asked for; /git-status reports that folder's last sync", async () => {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
    const status = async (dir?: string) => {
      const query = dir ? `?targetDir=${encodeURIComponent(dir)}` : '';
      const res = await fetch(`${fixture.baseUrl}/git-status${query}`, { headers: { 'X-Stikfix-Token': TEST_TOKEN } });
      assert.equal(res.status, 200);
      return await res.json() as { gitRepo: boolean; gitSyncStatus: { ok: boolean; error?: string } | null };
    };
    const send = async (extra: object) => {
      const res = await fetch(`${fixture.baseUrl}/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
        body: JSON.stringify({ ...freePayload('sync', repoB), ...extra }),
      });
      return await res.json() as { ok: boolean; syncError?: string };
    };
    const repoB = mkdtempSync(join(tmpdir(), 'sfx-folder-b-'));
    try {
      assert.equal((await status(repoB)).gitRepo, false);
      assert.equal(existsSync(join(repoB, 'notes')), false, 'asking creates nothing');
      git(repoB, 'init', '-q');
      git(repoB, 'config', 'user.name', 'b');
      git(repoB, 'config', 'user.email', 'b@example.com');
      git(repoB, 'commit', '-q', '--allow-empty', '-m', 'wip');

      // --git-sync on the host covers the host's own project, not a chosen folder.
      fixture.cfg.gitSync = true;
      await send({});
      assert.deepEqual(await status(repoB), { ok: true, gitRepo: true, gitSyncStatus: null, fetchStatus: null, privateFilesWarning: null });
      assert.equal(git(repoB, 'log', '--format=%s'), 'wip');
      fixture.cfg.gitSync = false;

      // Extensions up to 1.7.1 name no folder; and a folder that is not this one does not count.
      const old = await send({ gitSync: true });
      assert.match(old.syncError ?? '', /update the stikfix extension/);
      assert.match((await send({ gitSync: true, gitSyncFolder: fixture.cfg.root })).syncError ?? '', /this note went to/);
      assert.equal(git(repoB, 'log', '--format=%s'), 'wip');
      const status0 = (await status(repoB)).gitSyncStatus;
      assert.equal(status0?.ok, false);

      // Switched on for this folder: runs here, and the failed push (no remote) is reported here.
      await send({ gitSync: true, gitSyncFolder: repoB });
      for (let i = 0; i < 100 && !/git push/.test((await status(repoB)).gitSyncStatus?.error ?? ''); i++) await new Promise((r) => setTimeout(r, 50));
      assert.match((await status(repoB)).gitSyncStatus?.error ?? '', /git push -u/);
      assert.equal((await status()).gitSyncStatus, null, "the host's own project is unaffected");
      assert.match((await send({ gitSync: true, gitSyncFolder: repoB })).syncError ?? '', /git push -u/);

      const noToken = await fetch(`${fixture.baseUrl}/git-status`);
      assert.equal(noToken.status, 401);
      // Fetching starts only when asked for, and only for the notes' own folder.
      const list = (query: string) =>
        fetch(`${fixture.baseUrl}/annotations?targetDir=${encodeURIComponent(repoB)}${query}`, { headers: { 'X-Stikfix-Token': TEST_TOKEN } });
      const fetched = async () => (await status(repoB) as unknown as { fetchStatus: { error?: string } | null }).fetchStatus;
      await list('');
      await list(`&fetchFolder=${encodeURIComponent(targetRoot)}`);
      await gitSyncNote({ root: repoB, notesDir: join(repoB, 'notes'), serial: 9 });
      assert.equal(await fetched(), null);
      assert.equal((await list(`&fetchFolder=${encodeURIComponent(repoB)}`)).status, 200);
      await gitSyncNote({ root: repoB, notesDir: join(repoB, 'notes'), serial: 9 });
      assert.match((await fetched())?.error ?? '', /git push -u/);
      // Let the last background sync finish before the folder goes away.
      await gitSyncNote({ root: repoB, notesDir: join(repoB, 'notes'), serial: 9 });
    } finally {
      fixture.cfg.gitSync = false;
      rmSync(repoB, { recursive: true, force: true });
    }
  });

  it('a folder that is not a git repo: no error on the next Send', async () => {
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${fixture.baseUrl}/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
        body: JSON.stringify({ ...freePayload('plain', targetRoot), gitSync: true, gitSyncFolder: targetRoot }),
      });
      assert.equal((await res.json() as { syncError?: string }).syncError, undefined);
      await gitSyncNote({ root: targetRoot, notesDir: join(targetRoot, 'notes'), serial: 9 });
    }
    rmSync(join(targetRoot, 'notes'), { recursive: true, force: true });
  });

  it('(a) POST with valid targetDir writes under <targetDir>/notes and NOT under cfg.notesDir', async () => {
    const { readdirSync } = await import('node:fs');
    const cfgBefore = readdirSync(fixture.cfg.notesDir);

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
      body: JSON.stringify(freePayload('targetDir note', targetRoot)),
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean; file: string; serial: string };
    assert.equal(body.ok, true);

    // The .md file lives under <targetRoot>/notes
    const targetNotesDir = join(targetRoot, 'notes');
    assert.ok(
      body.file.startsWith(targetNotesDir),
      `Expected file under ${targetNotesDir}, got ${body.file}`
    );
    assert.ok(existsSync(body.file), 'the .md file should exist under <targetDir>/notes');
    const targetMd = readdirSync(targetNotesDir).filter(f => /\.md$/.test(f));
    assert.equal(targetMd.length, 1, 'exactly one .md under <targetDir>/notes');

    // cfg.notesDir must be unchanged — nothing leaked to the --root default
    const cfgAfter = readdirSync(fixture.cfg.notesDir);
    assert.deepEqual(cfgAfter.sort(), cfgBefore.sort(), 'cfg.notesDir must NOT receive the note');
  });

  it('(b) POST with a system-dir targetDir → 400 and writes nothing', async () => {
    const { readdirSync } = await import('node:fs');
    const cfgBefore = readdirSync(fixture.cfg.notesDir);
    const sysDir = process.platform === 'win32' ? 'C:\\Windows' : '/etc';

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
      body: JSON.stringify(freePayload('evil note', sysDir)),
    });
    assert.equal(res.status, 400, 'system-dir targetDir must be rejected with 400');
    const body = await res.json() as { ok: boolean; error: string };
    assert.equal(body.ok, false);

    // No write to cfg.notesDir, and the system dir got nothing (no <sysDir>/notes attempt persisted)
    const cfgAfter = readdirSync(fixture.cfg.notesDir);
    assert.deepEqual(cfgAfter.sort(), cfgBefore.sort(), 'no file may be written on a rejected targetDir');
  });

  it('(b2) POST with a non-existent targetDir → 400 and writes nothing', async () => {
    const ghost = join(targetRoot, 'nope-does-not-exist');
    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
      body: JSON.stringify(freePayload('ghost note', ghost)),
    });
    assert.equal(res.status, 400, 'non-existent targetDir must be rejected with 400');
    const body = await res.json() as { ok: boolean };
    assert.equal(body.ok, false);
  });

  it('(c) POST with NO targetDir writes under cfg.notesDir (regression guard)', async () => {
    const { readdirSync } = await import('node:fs');
    const cfgBefore = readdirSync(fixture.cfg.notesDir).filter(f => /\.md$/.test(f)).length;

    const res = await fetch(`${fixture.baseUrl}/annotation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stikfix-Token': TEST_TOKEN },
      body: JSON.stringify(freePayload('default note')),
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean; file: string };
    assert.equal(body.ok, true);
    assert.ok(
      body.file.startsWith(fixture.cfg.notesDir),
      `Expected file under cfg.notesDir, got ${body.file}`
    );
    const cfgAfter = readdirSync(fixture.cfg.notesDir).filter(f => /\.md$/.test(f)).length;
    assert.equal(cfgAfter, cfgBefore + 1, 'exactly one new .md under cfg.notesDir');
  });

  it('(d) GET /annotations?targetDir=<tmpdir> lists notes from <targetDir>/notes', async () => {
    // The (a) test already wrote one note under <targetRoot>/notes for this URL.
    const pageUrl = 'http://localhost:5173/td';
    const res = await fetch(
      `${fixture.baseUrl}/annotations?url=${encodeURIComponent(pageUrl)}&targetDir=${encodeURIComponent(targetRoot)}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN } }
    );
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean; pins: unknown[] };
    assert.equal(body.ok, true);
    assert.ok(Array.isArray(body.pins));
    assert.ok(body.pins.length >= 1, 'should list the note written under <targetDir>/notes');
  });

  it('GET /annotations with system-dir targetDir → 400 (re-validated read path)', async () => {
    const sysDir = process.platform === 'win32' ? 'C:\\Windows' : '/etc';
    const res = await fetch(
      `${fixture.baseUrl}/annotations?url=${encodeURIComponent('http://x/')}&targetDir=${encodeURIComponent(sysDir)}`,
      { headers: { 'X-Stikfix-Token': TEST_TOKEN } }
    );
    assert.equal(res.status, 400);
  });
});
