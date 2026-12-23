/**
 * git-sync against REAL git: two clones of one bare remote, standing in for two
 * computers (or two teammates) capturing notes in the same project.
 */

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitSyncNote, getLastGitSyncStatus, __resetGitSyncStateForTests } from '../src/git-sync.js';

let base: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function clone(name: string): string {
  const dir = join(base, name);
  git(base, 'clone', '-q', 'remote.git', name);
  git(dir, 'config', 'user.name', name);
  git(dir, 'config', 'user.email', `${name}@example.com`);
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

async function capture(root: string, file: string): Promise<void> {
  const notesDir = join(root, 'notes');
  mkdirSync(notesDir, { recursive: true });
  writeFileSync(join(notesDir, file), `note from ${file}\n`);
  await gitSyncNote({ root, notesDir, serial: Number(file.slice(0, 4)) });
}

const remoteFiles = () => git(base, '--git-dir=remote.git', 'ls-tree', '-r', '--name-only', 'main').split('\n').sort();

describe('git-sync between two computers', () => {
  let laptop: string;
  let desktop: string;

  beforeEach(() => {
    __resetGitSyncStateForTests();
    base = mkdtempSync(join(tmpdir(), 'sfx-two-'));
    git(base, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
    laptop = clone('laptop');
    git(laptop, 'checkout', '-q', '-B', 'main');
    writeFileSync(join(laptop, 'app.txt'), 'v1\n');
    git(laptop, 'add', '.');
    git(laptop, 'commit', '-qm', 'init');
    git(laptop, 'push', '-qu', 'origin', 'main');
    desktop = clone('desktop');
  });
  afterEach(() => { rmSync(base, { recursive: true, force: true }); });

  test('both computers capture note 0001: both reach the remote, uncommitted work is untouched', async () => {
    await capture(laptop, '0001-20260101-100000.md');
    writeFileSync(join(desktop, 'app.txt'), 'half-finished edit\n');
    const headBefore = () => git(desktop, 'rev-parse', '--abbrev-ref', 'HEAD');
    const branch = headBefore();

    await capture(desktop, '0001-20260101-110000.md');
    assert.deepEqual(getLastGitSyncStatus(desktop)?.error, undefined);
    assert.deepEqual(remoteFiles(), ['app.txt', 'notes/0001-20260101-100000.md', 'notes/0001-20260101-110000.md']);
    assert.equal(readFileSync(join(desktop, 'app.txt'), 'utf8'), 'half-finished edit\n');
    assert.equal(git(desktop, 'status', '--porcelain'), 'M app.txt');
    assert.equal(headBefore(), branch);

    // Keeps working while the desktop has still not pulled…
    await capture(laptop, '0002-20260101-120000.md').then(() => capture(desktop, '0002-20260101-130000.md'));
    assert.equal(getLastGitSyncStatus(desktop)?.ok, true);
    assert.equal(getLastGitSyncStatus(laptop)?.ok, true);
    assert.equal(remoteFiles().length, 5);

    // …and an ordinary pull afterwards brings everything together without conflicts.
    git(desktop, 'pull', '-q', '--rebase', '--autostash');
    assert.ok(existsSync(join(desktop, 'notes', '0002-20260101-120000.md')));
    assert.equal(git(desktop, 'rev-parse', 'HEAD'), git(desktop, 'rev-parse', '@{u}'));
  });

  test("never publishes the owner's own unpushed commits in rewritten form; says what to do", async () => {
    await capture(laptop, '0001-20260101-100000.md');
    writeFileSync(join(desktop, 'app.txt'), 'my own commit\n');
    git(desktop, 'commit', '-qam', 'wip');
    const head = git(desktop, 'rev-parse', 'HEAD');

    await capture(desktop, '0001-20260101-110000.md');
    const status = getLastGitSyncStatus(desktop);
    assert.equal(status?.ok, false);
    assert.match(status?.error ?? '', /unpushed commits of your own.*git pull/);
    assert.deepEqual(remoteFiles(), ['app.txt', 'notes/0001-20260101-100000.md']);
    assert.equal(git(desktop, 'rev-parse', 'HEAD~1'), head, 'only the note commit is added locally');
    assert.equal(getLastGitSyncStatus(laptop)?.ok, true, 'status is tracked per project');
  });
});
