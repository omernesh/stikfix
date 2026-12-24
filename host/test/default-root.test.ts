import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoot, defaultRoot, savedRoot } from '../src/config.js';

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

test('createRoot says what to do when the folder cannot be reached', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfx-root-'));
  try {
    assert.equal(createRoot(join(dir, 'new', 'notes')), undefined);
    writeFileSync(join(dir, 'gone'), ''); // a file, so no folder can be made below it
    assert.match(createRoot(join(dir, 'gone', 'notes')) ?? '', /init --root <folder>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
