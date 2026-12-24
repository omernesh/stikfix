import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultRoot, savedRoot } from '../src/config.js';

test('the default folder is stikfix-notes, in Documents on Windows', () => {
  assert.equal(defaultRoot('linux', '/home/a'), join('/home/a', 'stikfix-notes'));
  assert.equal(defaultRoot('win32', 'home'), join('home', 'Documents', 'stikfix-notes'));
});

test('savedRoot returns the folder of the last setup, and nothing for a missing or damaged config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfx-root-'));
  const file = join(dir, 'config.json');
  try {
    assert.equal(savedRoot(file), undefined);
    for (const broken of ['{', 'null', '{}', '{"root":""}', '{"root":7}']) {
      writeFileSync(file, broken);
      assert.equal(savedRoot(file), undefined, broken);
    }
    writeFileSync(file, '{"root":"/work/shop"}');
    assert.equal(savedRoot(file), '/work/shop');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('init explains what to do when the saved folder cannot be reached, and changes nothing', () => {
  const home = mkdtempSync(join(tmpdir(), 'sfx-home-'));
  try {
    writeFileSync(join(home, 'gone'), ''); // a file, so no folder can be made below it
    const config = join(home, '.config', 'stikfix', 'config.json');
    mkdirSync(join(home, '.config', 'stikfix'), { recursive: true });
    const before = JSON.stringify({ root: join(home, 'gone', 'notes') });
    writeFileSync(config, before);
    const bin = fileURLToPath(new URL('../../bin/stikfix.js', import.meta.url));
    const run = spawnSync(process.execPath, [bin, 'init'], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /init --root <folder>/);
    assert.doesNotMatch(run.stderr, /^\s+at /m);
    assert.equal(readFileSync(config, 'utf8'), before);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
