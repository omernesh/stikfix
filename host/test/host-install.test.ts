/** bin/host-install.ts: the permanent copy of the host that `npx stikfix init` creates. */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostDir, installHost, removeHost } from '../../bin/host-install.js';

describe('the permanent host folder', () => {
  let home: string;
  let cache: string;
  const inCache = (name: string, text: string) => {
    writeFileSync(join(cache, name), text);
    return join(cache, name);
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sfx-host-test-'));
    cache = join(home, 'cache');
    mkdirSync(cache);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  test('works without the cache, is updated in place, and is removed', () => {
    const [host, icon] = installHost(home, [inCache('host.cjs', 'one'), inCache('icon.png', 'png')]);
    rmSync(cache, { recursive: true });
    assert.equal(readFileSync(host, 'utf8'), 'one');
    assert.equal(readFileSync(icon, 'utf8'), 'png');

    mkdirSync(cache);
    assert.deepEqual(installHost(home, [inCache('host.cjs', 'two')]), [host]);
    assert.equal(readFileSync(host, 'utf8'), 'two');
    assert.deepEqual(readdirSync(hostDir(home)).sort(), ['host.cjs', 'icon.png']);

    removeHost(home);
    removeHost(home);
    assert.ok(!existsSync(hostDir(home)));
  });

  test('is removed while a host from it is running, and that host keeps working', async () => {
    const source = inCache('host.cjs', "process.on('message', () => process.send('here')); process.send('up');");
    const [host] = installHost(home, [source]);
    const child = spawn(process.execPath, [host], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    try {
      assert.deepEqual((await once(child, 'message'))[0], 'up');
      removeHost(home);
      assert.ok(!existsSync(hostDir(home)));
      child.send('still there?');
      assert.deepEqual((await once(child, 'message'))[0], 'here');
    } finally {
      child.kill();
      await once(child, 'exit');
    }
  });

  test('a failed copy keeps the old file and is reported', () => {
    const [host] = installHost(home, [inCache('host.cjs', 'one')]);
    rmSync(join(cache, 'host.cjs'));
    assert.throws(() => installHost(home, [join(cache, 'host.cjs')]));
    assert.equal(readFileSync(host, 'utf8'), 'one');
  });
});
