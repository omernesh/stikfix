import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { gitSyncEnabled, migrateGitSync, withGitSync } from '../git-sync-prefs.js';
import type { HostEntry } from '../types.js';

const host = (name: string, root: string): HostEntry =>
  ({ name, root, notesDir: `${root}/notes`, origins: [], port: 39240, token: 't' }) as HostEntry;

describe('git-sync switch per folder', () => {
  test('on for one folder never covers another', () => {
    const map = withGitSync({}, '/work/a', true);
    assert.equal(gitSyncEnabled(map, '/work/a'), true);
    assert.equal(gitSyncEnabled(map, '/work/a/'), true);
    assert.equal(gitSyncEnabled(map, '/work/b'), false);
    assert.equal(gitSyncEnabled(map, undefined), false);
    assert.equal(gitSyncEnabled(undefined, '/work/a'), false);
    assert.equal(gitSyncEnabled(withGitSync(map, '/work/a', false), '/work/a'), false);
  });

  test('Windows paths match whatever their case and slashes', () => {
    assert.equal(gitSyncEnabled(withGitSync({}, 'C:\\Work\\App', true), 'c:/work/app'), true);
  });

  test("an old per-host switch carries over to the host's own folder only", () => {
    const registry = { x: host('x', '/work/a'), off: host('off', '/work/c') };
    const map = migrateGitSync({ x: true, off: false, gone: true }, registry);
    assert.deepEqual(map, { '/work/a': true, '/work/c': false });
    assert.equal(gitSyncEnabled(map!, '/work/b'), false);
  });

  test('migration runs once and never overrides a folder choice', () => {
    const registry = { x: host('x', '/work/a') };
    assert.deepEqual(migrateGitSync({ x: true, '/work/a': false }, registry), { '/work/a': false });
    assert.equal(migrateGitSync({ '/work/a': false }, registry), null);
    assert.equal(migrateGitSync(undefined, registry), null);
  });
});
