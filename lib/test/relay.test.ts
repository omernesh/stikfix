/**
 * node:test unit tests for lib/relay.ts + lib/host-match.ts — the self-healing
 * relay behind every note send/read/edit/delete.
 *
 * Fake hosts answer like the real one: 401 unless the request carries their own
 * token, connection refused on any port nobody listens on.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { relayFetchWithRepair, describeErrorResponse } from '../relay.js';
import type { RelayDeps } from '../relay.js';
import { findLiveHost, pickHostForFolder, samePath } from '../host-match.js';
import { reconcileRegistry, withRegistryNames } from '../routing.js';
import type { HostEntry } from '../types.js';

function entry(name: string, port: number, root: string, token: string | null = null): HostEntry {
  return { name, port, root, notesDir: `${root}/notes`, origins: [], token };
}

/** A world of running hosts: port → { entry, real token }. */
function world(running: Array<{ host: HostEntry; realToken: string }>, tokens: Record<string, string> = {}, registry: Record<string, HostEntry> = {}) {
  const calls: Array<{ port: number; token: string; body: unknown }> = [];
  const pairedWith: string[] = [];
  let saved: HostEntry[] = [];
  const deps: RelayDeps = {
    fetchImpl: (async (url: string, init: RequestInit) => {
      const port = Number(new URL(url).port);
      const token = (init.headers as Record<string, string>)['X-Stikfix-Token'];
      calls.push({ port, token, body: init.body });
      const target = running.find((r) => r.host.port === port);
      if (!target) throw new TypeError('Failed to fetch');
      return token === target.realToken
        ? new Response(JSON.stringify({ ok: true, servedBy: target.host.name }), { status: 200 })
        : new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401 });
    }) as unknown as typeof fetch,
    discover: async () => running.map((r) => ({ ...r.host })),
    saveDiscovered: async (d) => {
      registry = reconcileRegistry(registry, d, tokens);
      return (saved = withRegistryNames(registry, d));
    },
    loadTokens: async () => tokens,
    fetchToken: async (host) => {
      pairedWith.push(host.name);
      const target = running.find((r) => r.host.root === host.root);
      return target ? { ok: true, token: target.realToken } : { ok: false, error: 'no such host' };
    },
  };
  return { deps, calls, pairedWith, saved: () => saved, registry: () => registry };
}

const POST = { path: '/annotation', init: { method: 'POST', body: '{"comment":"hi"}' } };
const servedBy = async (r: Response) => ((await r.json()) as { servedBy: string }).servedBy;

describe('relayFetchWithRepair', () => {
  test('healthy host: one request, no discovery, no re-pairing', async () => {
    const a = entry('a', 39240, '/p/a', 'tok-a');
    const w = world([{ host: a, realToken: 'tok-a' }]);
    const resp = await relayFetchWithRepair(a, POST, w.deps);
    assert.strictEqual(resp.status, 200);
    assert.strictEqual(w.calls.length, 1);
    assert.deepStrictEqual(w.pairedWith, []);
  });

  test('issue #2: folder note whose cached port now belongs to another host is delivered', async () => {
    // Host "a" is gone; host "b" took over its port. The cached token is a's.
    const staleA = entry('a', 39240, '/p/a', 'tok-a');
    const b = entry('b', 39240, '/p/b');
    const w = world([{ host: b, realToken: 'tok-b' }]);
    const resp = await relayFetchWithRepair(staleA, { ...POST, targetDir: '/p/b' }, w.deps);
    assert.strictEqual(resp.status, 200);
    assert.strictEqual(await servedBy(resp), 'b');
    assert.deepStrictEqual(w.pairedWith, ['b'], 'must pair with the host that answered, not the default one');
    assert.strictEqual(w.calls.at(-1)?.body, POST.init.body, 'the note body must survive the retry');
  });

  test('without a target folder the note is never filed under another project', async () => {
    const staleA = entry('a', 39240, '/p/a', 'tok-a');
    const b = entry('b', 39240, '/p/b');
    const w = world([{ host: b, realToken: 'tok-b' }], { b: 'tok-b' });
    await assert.rejects(relayFetchWithRepair(staleA, POST, w.deps), /host for "a" is not running/);
    assert.ok(w.calls.every((c) => c.token !== 'tok-b'), 'b must never receive an authorized request');
  });

  test('two projects with the same folder name: a note never lands in the other one, on any attempt', async () => {
    const a = entry('app', 39240, 'D:\\a\\app', 'tok-a');
    const b = entry('app', 39240, 'D:\\b\\app');
    const w = world([{ host: b, realToken: 'tok-b' }], { app: 'tok-a' }, { app: a });
    for (let attempt = 0; attempt < 3; attempt++) {
      await assert.rejects(relayFetchWithRepair(w.registry()['app'], POST, w.deps), /not running|unreachable/);
    }
    assert.ok(w.calls.every((c) => c.token !== 'tok-b'));
    assert.deepStrictEqual(w.pairedWith, []);
    assert.strictEqual(w.registry()['app'].root, 'D:\\a\\app', 'the stopped project keeps its name');
    assert.strictEqual(w.registry()['app (b)'].port, 39240);

    // b still works under its own entry, and a again once it is back.
    const toB = await relayFetchWithRepair(w.registry()['app (b)'], POST, w.deps);
    assert.strictEqual(toB.status, 200);
    const back = world([{ host: { ...a, port: 39241 }, realToken: 'tok-a' }], { app: 'tok-a' }, w.registry());
    assert.strictEqual((await relayFetchWithRepair(back.registry()['app'], POST, back.deps)).status, 200);
  });

  test('stale token on the right host: re-pairs with that host and retries once', async () => {
    const a = entry('a', 39240, '/p/a', 'old');
    const w = world([{ host: a, realToken: 'new' }]);
    const resp = await relayFetchWithRepair(a, POST, w.deps);
    assert.strictEqual(resp.status, 200);
    assert.deepStrictEqual(w.calls.map((c) => c.token), ['old', 'new']);
  });

  test('port swap: follows the project to its new port when another host took the old one', async () => {
    const cachedA = entry('a', 39240, '/p/a', 'tok-a');
    const b = entry('b', 39240, '/p/b');
    const movedA = entry('a', 39241, '/p/a');
    const w = world([{ host: b, realToken: 'tok-b' }, { host: movedA, realToken: 'tok-a' }]);
    const resp = await relayFetchWithRepair(cachedA, POST, w.deps);
    assert.strictEqual(await servedBy(resp), 'a');
    assert.strictEqual(w.saved().length, 2, 'corrected ports must be persisted');
  });

  test('port drift: connection refused → rediscovers and retries with the stored token', async () => {
    const cachedA = entry('a', 39240, '/p/a', 'tok-a');
    const movedA = entry('a', 39245, '/p/a');
    const w = world([{ host: movedA, realToken: 'tok-a' }], { a: 'tok-a' });
    const resp = await relayFetchWithRepair(cachedA, POST, w.deps);
    assert.strictEqual(resp.status, 200);
    assert.deepStrictEqual(w.pairedWith, []);
  });

  test('no live host: rejects with a visible next step', async () => {
    const w = world([]);
    await assert.rejects(relayFetchWithRepair(entry('a', 39240, '/p/a', 't'), POST, w.deps), /host is not running\. Click the stikfix icon/);
    await assert.rejects(relayFetchWithRepair(entry('a', 0, '/p/a', 't'), POST, w.deps), /host is not running\. Click the stikfix icon/);
  });

  test('re-pairing failure surfaces the native host error', async () => {
    const a = entry('a', 39240, '/p/a', 'old');
    const w = world([{ host: a, realToken: 'new' }]);
    w.deps.fetchToken = async () => ({ ok: false, error: 'Config not found' });
    await assert.rejects(relayFetchWithRepair(a, POST, w.deps), /re-pair.*"a".*Config not found/);
  });
});

describe('describeErrorResponse', () => {
  test('401 explains what to do instead of a bare "unauthorized"', async () => {
    const msg = await describeErrorResponse(new Response('{"error":"unauthorized"}', { status: 401 }), 'a');
    assert.match(msg, /"a" rejected the pairing token/);
  });
  test('other statuses pass the host error through, else the status code', async () => {
    assert.strictEqual(await describeErrorResponse(new Response('{"error":"Invalid target folder"}', { status: 400 }), 'a'), 'Invalid target folder');
    assert.strictEqual(await describeErrorResponse(new Response('oops', { status: 500 }), 'a'), 'HTTP 500');
  });
});

describe('host matching', () => {
  test('samePath: Windows paths ignore case, separator and trailing slash; POSIX paths do not ignore case', () => {
    assert.ok(samePath('D:\\Code\\App\\', 'd:/code/app'));
    assert.ok(!samePath('/p/App', '/p/app'));
    assert.ok(!samePath(undefined, undefined));
  });

  test('pickHostForFolder: own host first, then one with a valid port, never an unpaired one', () => {
    const reg = {
      dead: entry('dead', 0, '/p/dead', 'x'),
      unpaired: entry('unpaired', 39241, '/p/f'),
      live: entry('live', 39242, '/p/live', 'y'),
    };
    assert.strictEqual(pickHostForFolder(reg, {}, '/p/f')?.name, 'live');
    assert.strictEqual(pickHostForFolder(reg, {}, '/p/dead')?.name, 'dead');
    assert.strictEqual(pickHostForFolder({}, {}, '/p/f'), null);
  });

  test('findLiveHost: a renamed host is still recognized by its root', () => {
    const live = [entry('renamed', 39240, '/p/a')];
    assert.strictEqual(findLiveHost(live, entry('a', 39240, '/p/a'))?.name, 'renamed');
    assert.strictEqual(findLiveHost(live, entry('z', 39240, '/p/z')), null);
  });

  test('findLiveHost: the name counts only while a folder is unknown', () => {
    const live = [entry('app', 39240, '/b/app')];
    assert.strictEqual(findLiveHost(live, entry('app', 39240, '/a/app')), null);
    const unknown = { name: 'app', port: 39240, notesDir: '', origins: [], token: null };
    assert.strictEqual(findLiveHost(live, unknown), live[0]);
  });
});
