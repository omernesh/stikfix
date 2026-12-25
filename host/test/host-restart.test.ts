/** init replaces a host of another version that is still running, and nothing else (#64). */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { describeRestart, hostKind, otherRoots, restartHost, stopCommand, stopCommands } from '../../bin/host-restart.js';
import { isSameFolder } from '../src/probe.js';

describe('which process counts as our host', () => {
  const cases: Array<[NodeJS.Platform, string, string, string]> = [
    ['linux', '/usr/bin/node /home/a/.config/stikfix/host/stikfix-host.cjs --root /home/a/notes', '/home/a/notes', 'npx'],
    ['linux', 'node /home/a/my dir/stikfix-host.cjs --root /home/a/my notes --port 39250', '/home/a/my notes', 'npx'],
    ['linux', 'node /src/stikfix/dist/host/src/index.js --root /home/a/notes/', '/home/a/notes', 'npx'],
    ['linux', 'node /home/a/stikfix-host.cjs --root /home/a/other', '/home/a/notes', 'unknown'],
    ['linux', 'node /home/a/stikfix-host.cjs --root /home/a/notes --token abc', '/home/a/notes', 'unknown'],
    ['linux', 'node /home/a/stikfix-host.cjs --git-sync --root /home/a/notes', '/home/a/notes', 'unknown'],
    ['linux', 'node /home/a/server.js --root /home/a/notes', '/home/a/notes', 'unknown'],
    ['linux', 'vim stikfix-host.cjs', '/home/a/notes', 'unknown'],
  ];
  for (const [plat, command, root, kind] of cases) {
    test(`${kind}: ${command}`, { skip: process.platform === 'win32' }, () => {
      assert.equal(hostKind(command, root, plat), kind);
    });
  }

  const windows: Array<[string, string]> = [
    ['node  "C:\\Users\\a b\\stikfix\\host\\stikfix-host.cjs" --root "C:\\Users\\a b\\notes"', 'npx'],
    ['"C:\\Program Files\\nodejs\\node.exe" C:\\x\\stikfix-host.cjs --root "c:\\users\\A B\\notes" --port 39241', 'npx'],
    ['"C:\\Program Files\\Stikfix\\stikfix-host.exe" serve --root "C:\\Users\\a b\\notes"', 'installer'],
    ['"C:\\x\\other.exe" serve --root "C:\\Users\\a b\\notes"', 'unknown'],
  ];
  for (const [command, kind] of windows) {
    test(`Windows, ${kind}: ${command}`, { skip: process.platform !== 'win32' }, () => {
      assert.equal(hostKind(command, 'C:\\Users\\a b\\notes', 'win32'), kind);
    });
  }
});

test('Windows: the same folder in other upper and lower case is the same host', () => {
  assert.equal(isSameFolder('C:\\Notes', 'c:\\notes', 'win32'), true);
  assert.equal(isSameFolder('/home/a/Notes', '/home/a/notes', 'linux'), false);
});

test('the command for the user names the process if it is known, else the port', () => {
  assert.equal(stopCommand(39240, 12, 'win32'), 'taskkill /F /PID 12');
  assert.equal(stopCommand(39240, 12, 'linux'), 'kill 12');
  for (const plat of ['win32', 'darwin', 'linux'] as const) assert.match(stopCommand(39240, undefined, plat), /39240/);
});

describe('restartHost with real processes', () => {
  let dir: string, root: string, children: ChildProcess[];

  // Answers /status like a host, with the version that stands in its folder.
  const FAKE = `
    const fs = require('node:fs'), path = require('node:path');
    const root = process.argv[process.argv.indexOf('--root') + 1];
    const version = fs.readFileSync(path.join(__dirname, 'version'), 'utf8');
    const server = require('node:http').createServer((q, s) => s.end(JSON.stringify({ app: 'stikfix', version, root })));
    const fixed = process.argv.indexOf('--port');
    server.listen(fixed < 0 ? 0 : Number(process.argv[fixed + 1]), '127.0.0.1', () => {
      fs.writeFileSync(path.join(root, 'pid'), String(process.pid));
      fs.writeFileSync(path.join(root, '.stikfix-port'), String(server.address().port));
    });`;

  function program(version: string, file = 'stikfix-host.cjs'): string {
    const home = join(dir, `host ${version}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'version'), version);
    writeFileSync(join(home, file), FAKE);
    return join(home, file);
  }

  async function start(entry: string, more: string[] = []): Promise<ChildProcess> {
    const child = spawn(process.execPath, [entry, '--root', root, ...more], { stdio: 'ignore' });
    children.push(child);
    for (let i = 0; i < 100; i++) {
      try {
        readFileSync(join(root, '.stikfix-port'));
        return child;
      } catch {
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    throw new Error('the test host did not start');
  }

  const runningPid = () => Number(readFileSync(join(root, 'pid'), 'utf8'));
  const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
  const restart = (hostEntry = program('1.9.0')) =>
    restartHost({ root, version: '1.9.0', hostEntry, nodePath: process.execPath });

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'stikfix-restart-')));
    root = join(dir, 'my notes');
    mkdirSync(root);
    children = [];
  });
  afterEach(async () => {
    try {
      process.kill(runningPid());
    } catch {
      // not running
    }
    for (const child of children) if (alive(child)) child.kill();
    await new Promise((done) => setTimeout(done, 200));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('an older host is replaced', async () => {
    const old = await start(program('1.8.0'));
    const result = await restart();
    assert.equal(result.kind, 'restarted', JSON.stringify(result));
    assert.equal(alive(old), false);
    assert.notEqual(runningPid(), old.pid);
    const port = readFileSync(join(root, '.stikfix-port'), 'utf8');
    const status = await (await fetch(`http://127.0.0.1:${port}/status`)).json() as { version: string };
    assert.equal(status.version, '1.9.0');
    const text = describeRestart(result, '1.9.0', 'x')!.join('\n');
    assert.ok(text.includes('1.8.0') && text.includes('1.9.0') && text.includes(port), text);
  });

  test('whoever reads the output of the command is not kept waiting by the new host', async () => {
    await start(program('1.8.0'));
    const script = join(dir, 'update.mjs');
    const options = { root, version: '1.9.0', hostEntry: program('1.9.0'), nodePath: process.execPath };
    writeFileSync(script, `import { restartHost } from ${JSON.stringify(import.meta.resolve('../../bin/host-restart.js'))};
      console.log((await restartHost(${JSON.stringify(options)})).kind);`);
    // Waits until the output is closed, not only until the command ends.
    const output = execSync(`"${process.execPath}" "${script}" 2>&1`, { encoding: 'utf8', timeout: 60_000 });
    assert.equal(output.trim(), 'restarted');
  });

  test('a host keeps the port that it was started with', async () => {
    const free = createServer().listen(0, '127.0.0.1');
    await once(free, 'listening');
    const { port } = free.address() as AddressInfo;
    free.close();
    await once(free, 'close');
    await start(program('1.8.0'), ['--port', String(port)]);
    assert.deepEqual(await restart(), { kind: 'restarted', from: '1.8.0', port });
  });

  test('a stopped host that its parent has not collected yet counts as stopped', { skip: process.platform === 'win32' }, async () => {
    const entry = program('1.8.0');
    // The shell becomes `sleep`, which never collects its child.
    children.push(spawn('/bin/sh', ['-c', '"$0" "$1" --root "$2" & exec sleep 30', process.execPath, entry, root], { stdio: 'ignore' }));
    for (let i = 0; i < 100 && !existsSync(join(root, '.stikfix-port')); i++) await new Promise((done) => setTimeout(done, 100));
    const result = await restart();
    assert.equal(result.kind, 'restarted', JSON.stringify(result));
  });

  test('nothing happens without a host, or if it already has this version', async () => {
    assert.deepEqual(await restart(), { kind: 'none' });
    const host = await start(program('1.9.0'));
    assert.deepEqual(await restart(), { kind: 'current', version: '1.9.0' });
    assert.ok(alive(host));
  });

  for (const [what, file, more] of [
    ['another program that answers like stikfix', 'server.cjs', []],
    ['a host started with own options', 'stikfix-host.cjs', ['--token', 'secret']],
  ] as Array<[string, string, string[]]>) {
    test(`${what} keeps running, and the user gets the command`, async () => {
      const other = await start(program('1.8.0', file), more);
      const result = await restart();
      assert.equal(result.kind, 'not-stopped', JSON.stringify(result));
      assert.ok(alive(other));
      const text = describeRestart(result, '1.9.0', 'x')!.join('\n');
      assert.ok(text.includes(stopCommand(0, other.pid)), text);
      assert.ok(!text.includes('secret'));
    });
  }

  test('hosts of other projects are found, and only those', async () => {
    await start(program('1.8.0'));
    const port = Number(readFileSync(join(root, '.stikfix-port'), 'utf8'));
    assert.deepEqual(await otherRoots(join(dir, 'default'), [port, 1]), [root]);
    assert.deepEqual(await otherRoots(root, [port, 1]), []);
  });

  test('uninstall gets the command for every running host, and nothing without one', async () => {
    const host = await start(program('1.8.0'));
    const port = Number(readFileSync(join(root, '.stikfix-port'), 'utf8'));
    assert.deepEqual(await stopCommands([port, 1]), [stopCommand(port, host.pid)]);
    assert.ok(alive(host));
    assert.deepEqual(await stopCommands([1]), []);
  });

  test('a new host that does not start is reported', { timeout: 60_000 }, async () => {
    const old = await start(program('1.8.0'));
    const broken = join(dir, 'broken.cjs');
    writeFileSync(broken, 'process.exit(1)');
    const result = await restart(broken);
    assert.deepEqual(result, { kind: 'not-started', from: '1.8.0' });
    assert.equal(alive(old), false);
  });
});
