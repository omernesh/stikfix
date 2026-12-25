/** Runs the real host, with the project's own files as a drive that is not running leaves them. */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { readState, stateDir, statePath } from '../src/state-files.js';

const HOST = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');
let dir: string, home: string, root: string, children: ChildProcess[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfx-state-'));
  home = join(dir, 'home');
  root = join(dir, 'my notes');
  mkdirSync(home);
  mkdirSync(root);
  children = [];
});
afterEach(async () => {
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
});

/** Starts the host and returns its first line of output. */
async function start(...more: string[]): Promise<string> {
  const child = spawn(process.execPath, [HOST, '--root', root, ...more], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let errors = '';
  child.stderr.on('data', (chunk) => (errors += String(chunk)));
  const line = once(createInterface({ input: child.stdout }), 'line').then(([text]) => text as string);
  const ended = once(child, 'exit').then(([code]) => Promise.reject(new Error(`the host ended with ${String(code)}: ${errors}`)));
  return Promise.race([line, ended]);
}
async function stop(): Promise<void> {
  const child = children.at(-1)!;
  child.kill('SIGKILL');
  await once(child, 'exit');
}
const info = (line: string) => JSON.parse(line) as { port: number; token: string };

test('port and token are in the home folder, and nothing of ours is in the project', async () => {
  const { port, token } = info(await start());
  assert.equal(readState(root, 'port', home), String(port));
  assert.equal(readState(root, 'token', home), token);
  if (process.platform !== 'win32') assert.equal(statSync(statePath(root, 'token', home)).mode & 0o777, 0o600);
  for (const file of ['port', 'token', 'sent']) assert.ok(!existsSync(join(root, `.stikfix-${file}`)), file);
  await stop();
  assert.equal(info(await start()).token, token, 'the browser stays paired after a restart');
  await stop();
  assert.equal(info(await start('--token', 'own')).token, 'own');
});

test('the token of an older version is taken over, and its file stays for other computers', async () => {
  writeFileSync(join(root, '.stikfix-token'), 'old-token\n');
  writeFileSync(join(root, '.stikfix-port'), '1');
  assert.equal(info(await start()).token, 'old-token');
  assert.equal(readFileSync(join(root, '.stikfix-token'), 'utf8'), 'old-token\n');
});

test('the host starts and saves notes when its old files can be neither read nor replaced', async () => {
  // A folder with that name fails like a cloud file whose drive is not running.
  for (const file of ['port', 'token', 'sent']) mkdirSync(join(root, `.stikfix-${file}`));
  const { port, token } = info(await start());
  const answer = await fetch(`http://127.0.0.1:${port}/annotation`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-stikfix-token': token },
    body: JSON.stringify({
        mode: 'free', comment: 'hello', requestId: 'r1',
        page: { url: 'http://localhost/', title: 't' }, viewport: { width: 800, height: 600, devicePixelRatio: 1 },
      }),
  });
  assert.equal(answer.status, 200, await answer.clone().text());
  assert.match(readState(root, 'sent', home), /0001/);
});

test('a second start finds the running host without its port file', async () => {
  const { port } = info(await start());
  rmSync(stateDir(root, home), { recursive: true });
  assert.match(await start(), new RegExp(`already running .* on port ${port} `));
  assert.equal(readState(root, 'port', home), String(port), 'the launcher waits for this');
});

test('a port file left by a host that has ended does not stop a new one', async () => {
  const other = createServer((_req, res) => res.end('{}')).listen(0, '127.0.0.1');
  await once(other, 'listening');
  mkdirSync(stateDir(root, home), { recursive: true });
  writeFileSync(statePath(root, 'port', home), String((other.address() as AddressInfo).port));
  try {
    assert.ok(info(await start()).port > 0);
  } finally {
    other.close();
  }
});
