/** bin/extension-install.ts: the extension folder that `npx stikfix init` creates. */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensionDir, installExtension, removeExtension } from '../../bin/extension-install.js';
import { MANIFEST_PUBLIC_KEY } from '../src/extension-id.js';

describe('the extension folder', () => {
  let home: string;
  let built: string;

  const build = (version: string, script: string) => {
    rmSync(built, { recursive: true, force: true });
    mkdirSync(join(built, 'chunks'), { recursive: true });
    writeFileSync(join(built, 'manifest.json'), JSON.stringify({ version, key: MANIFEST_PUBLIC_KEY }));
    writeFileSync(join(built, 'chunks', script), '');
  };
  const installedVersion = () =>
    (JSON.parse(readFileSync(join(extensionDir(home), 'manifest.json'), 'utf8')) as { version: string }).version;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sfx-ext-test-'));
    built = join(home, 'package');
    build('1.0.0', 'a.js');
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  test('is created, and updated without leftovers', () => {
    assert.deepEqual(installExtension(home, built), { ok: true, path: extensionDir(home) });
    assert.equal(installedVersion(), '1.0.0');

    build('1.1.0', 'b.js');
    assert.equal(installExtension(home, built).ok, true);
    assert.equal(installedVersion(), '1.1.0');
    assert.ok(existsSync(join(extensionDir(home), 'chunks', 'b.js')));
    assert.ok(!existsSync(join(extensionDir(home), 'chunks', 'a.js')));
  });

  test("someone else's folder is never replaced or removed", () => {
    mkdirSync(extensionDir(home));
    const file = join(extensionDir(home), 'mine.txt');
    writeFileSync(file, 'keep me');

    assert.equal(installExtension(home, built).ok, false);
    assert.equal(removeExtension(home).removed, false);
    assert.equal(readFileSync(file, 'utf8'), 'keep me');
  });

  test('a package without the extension is reported and leaves the old copy alone', () => {
    installExtension(home, built);
    const result = installExtension(home, join(home, 'missing'));
    assert.ok(!result.ok && result.error.includes('no built extension'));
    assert.equal(installedVersion(), '1.0.0');
  });

  test('a copy that stopped halfway can be repeated or removed', () => {
    const dir = extensionDir(home);
    // A folder in place of a file makes the copy fail there, like a locked file on Windows.
    const block = () => mkdirSync(join(dir, 'chunks', 'b.js', 'locked'), { recursive: true });

    // An update keeps the old version's manifest until all other files are there.
    installExtension(home, built);
    build('1.1.0', 'b.js');
    block();
    assert.equal(installExtension(home, built).ok, false);
    assert.equal(installedVersion(), '1.0.0');
    rmSync(join(dir, 'chunks', 'b.js'), { recursive: true });
    assert.equal(installExtension(home, built).ok, true);
    assert.equal(installedVersion(), '1.1.0');
    assert.ok(!existsSync(join(dir, 'chunks', 'a.js')));

    // A first copy that has only got as far as the manifest.
    rmSync(join(dir, 'chunks'), { recursive: true });
    block();
    assert.equal(installExtension(home, built).ok, false);
    assert.equal(removeExtension(home).removed, true);
    assert.ok(!existsSync(dir));
  });

  test('is removed on uninstall', () => {
    installExtension(home, built);
    assert.equal(removeExtension(home).removed, true);
    assert.ok(!existsSync(extensionDir(home)));
    assert.equal(removeExtension(home).removed, false);
  });
});
