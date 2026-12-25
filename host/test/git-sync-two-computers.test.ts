/**
 * git-sync against REAL git: two clones of one bare remote, standing in for two
 * computers (or two teammates) capturing notes in the same project.
 */

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitSyncNote, checkGitSyncStatus, getLastGitSyncStatus, isGitRepo, NOT_A_GIT_REPO, __resetGitSyncStateForTests } from '../src/git-sync.js';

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

/** Git for Windows checks text files out with CRLF by default. */
const textOf = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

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

  test('an unfinished file is not committed, and one that already was goes away with the next note', async () => {
    const temp = join(laptop, 'notes', '.0001-20260101-100000.md.3f0c1f0e-0000-4000-8000-000000000000.tmp');
    mkdirSync(join(laptop, 'notes'));
    writeFileSync(temp, 'half');
    await capture(laptop, '0001-20260101-100000.md');
    assert.equal(getLastGitSyncStatus(laptop)?.ok, true);
    assert.deepEqual(remoteFiles(), ['app.txt', 'notes/0001-20260101-100000.md']);

    git(laptop, 'add', '-f', temp);
    git(laptop, 'commit', '-qm', 'as an older host did');
    git(laptop, 'push', '-q');
    rmSync(temp);
    await capture(laptop, '0002-20260101-100000.md');
    assert.deepEqual(remoteFiles(), ['app.txt', 'notes/0001-20260101-100000.md', 'notes/0002-20260101-100000.md']);
  });

  test('both computers capture note 0001: both reach the remote, uncommitted work is untouched', async () => {
    await capture(laptop, '0001-20260101-100000.md');
    writeFileSync(join(desktop, 'app.txt'), 'half-finished edit\n');
    const headBefore = () => git(desktop, 'rev-parse', '--abbrev-ref', 'HEAD');
    const branch = headBefore();

    await capture(desktop, '0001-20260101-110000.md');
    assert.deepEqual(getLastGitSyncStatus(desktop)?.error, undefined);
    assert.deepEqual(remoteFiles(), ['app.txt', 'notes/0001-20260101-100000.md', 'notes/0001-20260101-110000.md']);
    assert.equal(textOf(join(desktop, 'app.txt')), 'half-finished edit\n');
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

  const N1 = '0001-20260101-100000.md';
  const N2 = '0002-20260101-110000.md';
  const N3 = '0003-20260101-120000.md';
  const onRemote = (path: string) => git(base, '--git-dir=remote.git', 'show', `main:${path}`);
  const log = () => git(base, '--git-dir=remote.git', 'log', '--format=%s', 'main');
  const waits = (root: string) => getLastGitSyncStatus(root)?.waiting === true;
  const ok = (root: string) => assert.equal(getLastGitSyncStatus(root)?.error, undefined);

  // What the owner can do to a note that is already synced, before sending another.
  const changes: Record<string, { act: (notes: string) => void; expected: string[]; check?: () => void }> = {
    edit: {
      act: (notes) => writeFileSync(join(notes, N1), 'edited text\n'),
      expected: [N1, N2, N3],
      check: () => assert.equal(onRemote(`notes/${N1}`), 'edited text'),
    },
    delete: { act: (notes) => rmSync(join(notes, N1)), expected: [N2, N3] },
    archive: {
      act: (notes) => renameSync(join(notes, N1), join(notes, N1.replace('.md', '.read.md'))),
      expected: [N1.replace('.md', '.read.md'), N2, N3],
    },
  };

  for (const [name, change] of Object.entries(changes)) {
    for (const ownWork of [false, true]) {
      for (const pull of ['--no-rebase', '--rebase']) {
        test(`${name} a synced note${ownWork ? ', with unpushed work of my own' : ''}, then pull ${pull}`, async () => {
          if (ownWork) {
            writeFileSync(join(desktop, 'app.txt'), 'my own commit\n');
            git(desktop, 'commit', '-qam', 'wip');
          }
          await capture(laptop, N2); // the other computer is always first
          await capture(desktop, N1);
          ok(desktop);
          change.act(join(desktop, 'notes'));
          await capture(desktop, N3);
          ok(desktop);

          const notes = change.expected.map((f) => `notes/${f}`);
          assert.equal(waits(desktop), ownWork);
          assert.deepEqual(remoteFiles(), ownWork ? ['app.txt', `notes/${N2}`] : ['app.txt', ...notes].sort());
          assert.equal(onRemote('app.txt'), 'v1', 'my own work is not published');
          assert.doesNotMatch(log(), /wip/);
          assert.equal(git(desktop, 'status', '--porcelain'), '');

          git(desktop, 'pull', '-q', '--no-edit', pull);
          const here = git(desktop, 'ls-files').split('\n').sort();
          assert.deepEqual(here, ['app.txt', ...notes].sort(), 'nothing lost, nothing back');
          assert.equal(textOf(join(desktop, 'app.txt')), ownWork ? 'my own commit\n' : 'v1\n');
          git(desktop, 'push', '-q'); // and my own push still goes through
          assert.equal(onRemote('app.txt'), ownWork ? 'my own commit' : 'v1');
          assert.deepEqual(remoteFiles(), ['app.txt', ...notes].sort());
          change.check?.();
          assert.equal(git(desktop, 'log', '--format=%s', '--merges', '--grep=^stikfix: note'), '', 'no merge commit of ours');
        });
      }
    }
  }

  test('with unpushed work a note waits, my work stays private, and an amended change is not lost', async () => {
    writeFileSync(join(desktop, 'app.txt'), 'one\n');
    git(desktop, 'commit', '-qam', 'wip');
    writeFileSync(join(desktop, 'staged.txt'), 'staged, not committed\n');
    git(desktop, 'add', 'staged.txt');
    const wip = git(desktop, 'rev-parse', 'HEAD');

    await capture(desktop, N1);
    await capture(desktop, N2);
    ok(desktop);
    assert.equal((await checkGitSyncStatus(desktop))?.waiting, true);
    assert.deepEqual(remoteFiles(), ['app.txt']);
    assert.equal(git(desktop, 'status', '--porcelain'), 'A  staged.txt');
    assert.equal(git(desktop, 'rev-parse', 'HEAD~2'), wip, 'only the two note commits on top');

    writeFileSync(join(desktop, 'app.txt'), 'two\n');
    git(desktop, 'commit', '-qa', '--amend', '--no-edit');
    writeFileSync(join(laptop, 'other.txt'), 'theirs\n');
    git(laptop, 'add', '.');
    git(laptop, 'commit', '-qm', 'theirs');
    git(laptop, 'push', '-q');
    git(desktop, 'pull', '-q', '--rebase');
    assert.equal(textOf(join(desktop, 'app.txt')), 'two\n');
    assert.equal((await checkGitSyncStatus(desktop))?.waiting, true, 'pulled, but not pushed yet');

    git(desktop, 'push', '-q');
    assert.deepEqual(remoteFiles(), ['app.txt', `notes/${N1}`, `notes/${N2}`, 'other.txt', 'staged.txt']);
    assert.equal((await checkGitSyncStatus(desktop))?.waiting, undefined, 'pushed, so nothing waits');
    await capture(desktop, N3);
    assert.ok(remoteFiles().includes(`notes/${N3}`), 'and the next note goes out by itself again');
  });

  const hook = (root: string, name: string, script: string) =>
    writeFileSync(join(root, '.git', 'hooks', name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });

  for (const [when, name] of [['pushed', 'pre-push'], ['committed', 'post-commit']]) {
    test(`switching branches while a note is being ${when} never loses it`, async () => {
      git(desktop, 'branch', 'feature');
      const feature = git(desktop, 'rev-parse', 'feature');
      hook(desktop, name, 'git checkout -q feature');
      await capture(desktop, N1);
      rmSync(join(desktop, '.git', 'hooks', name));

      ok(desktop);
      assert.equal(git(desktop, 'rev-parse', 'feature'), feature, 'the other branch is untouched');
      assert.ok(remoteFiles().includes(`notes/${N1}`));
      git(desktop, 'commit', '-q', '--allow-empty', '-m', 'work on feature');
      git(desktop, 'checkout', '-q', 'main');
      git(desktop, 'merge', '-q', '--no-edit', 'feature');
      git(desktop, 'pull', '-q', '--no-rebase', '--no-edit');
      assert.ok(existsSync(join(desktop, 'notes', N1)));
    });
  }

  test('a note commit undone during the push comes back with a pull', async () => {
    const before = git(desktop, 'rev-parse', 'HEAD');
    hook(desktop, 'pre-push', 'git reset -q --hard HEAD~1');
    await capture(desktop, N1);
    rmSync(join(desktop, '.git', 'hooks', 'pre-push'));
    ok(desktop);
    assert.equal(git(desktop, 'rev-parse', 'HEAD'), before);
    git(desktop, 'pull', '-q', '--no-rebase', '--no-edit');
    assert.ok(existsSync(join(desktop, 'notes', N1)));
  });

  test('my edits inside an unpushed merge commit stay private', async () => {
    writeFileSync(join(laptop, 'other.txt'), 'theirs\n');
    git(laptop, 'add', '.');
    git(laptop, 'commit', '-qm', 'theirs');
    git(laptop, 'push', '-q');
    git(desktop, 'commit', '-q', '--allow-empty', '-m', 'empty');
    git(desktop, 'pull', '-q', '--no-rebase', '--no-commit');
    writeFileSync(join(desktop, 'app.txt'), 'edited in the merge\n');
    git(desktop, 'commit', '-qam', 'merge');

    await capture(desktop, N1);
    ok(desktop);
    assert.equal(onRemote('app.txt'), 'v1');
    assert.ok(waits(desktop));
    assert.deepEqual(remoteFiles(), ['app.txt', 'other.txt']);
    git(desktop, 'push', '-q');
    assert.equal(onRemote('app.txt'), 'edited in the merge');
  });

  test('the same note changed on both computers: reported, nothing overwritten, fixed by a pull', async () => {
    await capture(laptop, N1);
    git(desktop, 'pull', '-q');
    writeFileSync(join(laptop, 'notes', N1), 'laptop version\n');
    await capture(laptop, N2);
    writeFileSync(join(desktop, 'notes', N1), 'desktop version\n');
    await capture(desktop, N3);

    assert.match(getLastGitSyncStatus(desktop)?.error ?? '', /same note was changed.*git pull/);
    assert.equal(onRemote(`notes/${N1}`), 'laptop version');
    assert.equal(textOf(join(desktop, 'notes', N1)), 'desktop version\n');
    ok(laptop); // status is tracked per project

    assert.throws(() => git(desktop, 'pull', '-q', '--no-rebase', '--no-edit'));
    writeFileSync(join(desktop, 'notes', N1), 'both\n');
    git(desktop, 'commit', '-qam', 'merged');
    await capture(desktop, '0004-20260101-130000.md');
    ok(desktop);
    assert.equal(onRemote(`notes/${N1}`), 'both');
  });

  test('project in a subfolder of the repo, with unpushed work', async () => {
    const web = join(desktop, 'packages', 'my web');
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, 'index.html'), 'mine\n');
    git(desktop, 'add', '.');
    git(desktop, 'commit', '-qm', 'wip');
    await capture(laptop, N1);
    await capture(web, N2);
    ok(web);
    assert.ok(waits(web));
    git(desktop, 'pull', '-q', '--rebase');
    await capture(web, N3);
    assert.equal((await checkGitSyncStatus(web))?.waiting, true);
    git(desktop, 'push', '-q');
    assert.equal((await checkGitSyncStatus(web))?.waiting, undefined);
    assert.deepEqual(remoteFiles(), ['app.txt', `notes/${N1}`, `packages/my web/index.html`, `packages/my web/notes/${N2}`, `packages/my web/notes/${N3}`]);
  });

  test('a branch without upstream is not published; says what to do', async () => {
    git(desktop, 'checkout', '-q', '-b', 'secret-feature');
    await capture(desktop, N1);
    assert.match(getLastGitSyncStatus(desktop)?.error ?? '', /git push -u/);
    assert.equal(git(base, '--git-dir=remote.git', 'branch', '--list', 'secret-feature'), '');
  });

  test('a folder that becomes a git repo later is picked up without a restart', async () => {
    const plain = join(base, 'plain');
    await capture(plain, N1);
    assert.equal(getLastGitSyncStatus(plain)?.error, NOT_A_GIT_REPO);
    git(plain, 'init', '-q');
    assert.equal(await isGitRepo(plain), true);
  });
});
