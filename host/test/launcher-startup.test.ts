/**
 * Runs the real Windows launcher and host on a project in a cloud folder whose program, like
 * OneDrive, is not running: Windows then refuses to read files that are only in the cloud.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLauncherVbs } from '../src/bootstrap/register.js';
import { readState, statePath } from '../src/state-files.js';
import { findListener } from '../../bin/host-restart.js';

const HOST = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');
const CLOUD = join(process.cwd(), 'host', 'test', 'cloud-folder.ps1');
const cloud = (action: string, folder: string) =>
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CLOUD, action, folder], { encoding: 'utf8' });

test(
  'the launcher starts the host while the program of the cloud folder is not running',
  { skip: process.platform !== 'win32', timeout: 120_000 },
  async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sfx-launch-')));
    const home = join(dir, 'home');
    const drive = join(dir, 'Cloud Drive');
    const root = join(drive, 'my project');
    mkdirSync(home);
    mkdirSync(join(root, 'notes'), { recursive: true });
    const old = ['.stikfix-port', '.stikfix-token', '.stikfix-sent', join('notes', '0001-20260101-100000.md')];
    for (const file of old) writeFileSync(join(root, file), '39240');
    const vbs = join(dir, 'launch.vbs');
    writeFileSync(vbs, '\uFEFF' + buildLauncherVbs({ hostEntry: HOST, root, portFile: statePath(root, 'port', home) }), 'utf16le');

    cloud('disconnect', drive);
    try {
      for (const file of old) assert.throws(() => readFileSync(join(root, file)), file);

      const run = spawnSync('cscript.exe', ['//B', '//Nologo', vbs, '/startup'], {
        timeout: 60_000, env: { ...process.env, USERPROFILE: home },
      });
      assert.equal(run.status, 0);
      assert.match(readFileSync(join(dir, 'stikfix-launch.log'), 'utf16le'), /started on port \d+/);

      const port = readState(root, 'port', home);
      const headers = { 'content-type': 'application/json', 'x-stikfix-token': readState(root, 'token', home) };
      const sent = await fetch(`http://127.0.0.1:${port}/annotation`, {
        method: 'POST', headers,
        body: JSON.stringify({
        mode: 'free', comment: 'hello', requestId: 'r1',
        page: { url: 'http://localhost/', title: 't' }, viewport: { width: 800, height: 600, devicePixelRatio: 1 },
      }),
      });
      assert.equal(sent.status, 200, await sent.clone().text());
      const notes = readdirSync(join(root, 'notes')).filter((name) => name.startsWith('0002-'));
      assert.equal(notes.length, 1);
      assert.match(readFileSync(join(root, 'notes', notes[0]!), 'utf8'), /hello/);
      const list = await fetch(`http://127.0.0.1:${port}/annotations?scope=all`, { headers });
      assert.equal(list.status, 200);
      assert.match(await list.text(), /hello/);
    } finally {
      const port = Number(readState(root, 'port', home));
      const host = port !== 39240 || readState(root, 'token', home) !== '39240' ? findListener(port) : null;
      if (host) process.kill(host.pid);
      cloud('remove', drive);
      rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
    }
  },
);
