/** Runs the real Windows sign-in launcher while a project file cannot be read yet. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLauncherVbs } from '../src/bootstrap/register.js';

/** Like the real host, it stops when it cannot read the port file. It ends by itself. */
const STUB_HOST = `
const fs = require('fs'), path = require('path');
const root = process.argv[process.argv.indexOf('--root') + 1];
fs.appendFileSync(path.join(__dirname, 'starts.txt'), 'x');
fs.readFileSync(path.join(root, '.stikfix-port'), 'utf8');
const server = require('http').createServer((req, res) => res.end(JSON.stringify({ app: 'stikfix', root })));
server.listen(0, '127.0.0.1', () => fs.writeFileSync(path.join(root, '.stikfix-port'), String(server.address().port)));
setTimeout(() => process.exit(), 8000);
`;

test(
  'the sign-in launcher waits until the project files can be read, as OneDrive starts later',
  { skip: process.platform !== 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfx-launch-'));
    const root = join(dir, 'my project');
    const portFile = join(root, '.stikfix-port');
    mkdirSync(root);
    writeFileSync(portFile, '1');
    writeFileSync(join(dir, 'host.cjs'), STUB_HOST);
    const vbs = join(dir, 'launch.vbs');
    writeFileSync(vbs, '\uFEFF' + buildLauncherVbs({ hostEntry: join(dir, 'host.cjs'), root }), 'utf16le');

    // The folder is there, but its file is not readable for the first seconds.
    const lock = spawn('powershell.exe', [
      '-NoProfile', '-Command',
      `$f = [IO.File]::Open('${portFile}', 'Open', 'Read', 'None'); 'locked'; Start-Sleep 5; $f.Close()`,
    ]);
    const unlocked = once(lock, 'exit');
    try {
      await once(lock.stdout, 'data');
      const run = spawnSync('cscript.exe', ['//B', '//Nologo', vbs, '/startup'], { timeout: 60_000 });
      assert.equal(run.status, 0);
      assert.match(readFileSync(join(dir, 'stikfix-launch.log'), 'utf16le'), /started on port \d+/);
      assert.equal(readFileSync(join(dir, 'starts.txt'), 'utf8'), 'x', 'started exactly once');
    } finally {
      await unlocked;
      rmSync(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
    }
  },
);
