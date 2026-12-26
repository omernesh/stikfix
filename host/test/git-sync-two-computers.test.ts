/**
 * git-sync against REAL git: two clones of one bare remote, standing in for two
 * computers (or two teammates) capturing notes in the same project.
 */

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gitSyncNote, checkGitSyncStatus, fetchNotes, fetchNotesIfDue, getLastFetchStatus, getLastGitSyncStatus, isGitRepo, NOT_A_GIT_REPO, __resetGitSyncStateForTests } from '../src/git-sync.js';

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

/** GIT_ASKPASS, which editors set, comes before the other ways to ask. */
function withoutAskpass(): NodeJS.ProcessEnv {
  const { GIT_ASKPASS: _, ...env } = process.env;
  return env;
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
  // Windows: git's connection program ends a moment after the test server.
  afterEach(() => rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));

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

    await gitSyncNote({ root: desktop, notesDir: join(desktop, 'notes'), serial: 2 });
    assert.ok(waits(desktop), 'also when there was nothing new to commit');
    __resetGitSyncStateForTests();
    assert.equal((await checkGitSyncStatus(desktop, join(desktop, 'notes')))?.waiting, true, 'and after a restart');
    assert.equal(await checkGitSyncStatus(laptop, join(laptop, 'notes')), null);
    await gitSyncNote({ root: desktop, notesDir: join(desktop, 'notes'), serial: 2 });
    assert.ok(waits(desktop));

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

  test('a push that failed is still known after a restart, until the next note takes it along', async () => {
    renameSync(join(base, 'remote.git'), join(base, 'away.git'));
    await capture(desktop, N1);
    assert.equal(getLastGitSyncStatus(desktop)?.ok, false);
    renameSync(join(base, 'away.git'), join(base, 'remote.git'));
    __resetGitSyncStateForTests();
    const status = await checkGitSyncStatus(desktop, join(desktop, 'notes'));
    assert.equal(status?.unsent, true);
    assert.equal(status?.waiting, undefined);
    await capture(desktop, N2);
    assert.deepEqual(remoteFiles(), ['app.txt', `notes/${N1}`, `notes/${N2}`]);
    assert.equal((await checkGitSyncStatus(desktop, join(desktop, 'notes')))?.unsent, undefined);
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
    assert.match((await checkGitSyncStatus(desktop))?.error ?? '', /git push -u origin secret-feature"/);
    assert.equal(git(base, '--git-dir=remote.git', 'branch', '--list', 'secret-feature'), '');
    git(desktop, 'push', '-qu', 'origin', 'secret-feature');
    assert.equal((await checkGitSyncStatus(desktop))?.ok, true, 'done as told, so the message goes away');
  });

  test('notes that were pushed by hand do not pass for the sync of the next note', async () => {
    git(desktop, 'checkout', '-q', '-b', 'by-hand');
    await capture(desktop, N1);
    const failed = await checkGitSyncStatus(desktop);
    assert.equal(failed?.ok, false);
    git(desktop, 'push', '-qu', 'origin', 'by-hand');
    // The page asks like this while the next note is still on its way.
    await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual(await checkGitSyncStatus(desktop), { ok: true, at: failed?.at });
  });

  test('the command it names works, also when the remote is called something else', async () => {
    git(desktop, 'checkout', '-q', '-b', 'team/one');
    git(desktop, 'remote', 'rename', 'origin', 'company');
    await capture(desktop, N1);
    const command = /"git (push [^"]+)"/.exec((await checkGitSyncStatus(desktop))?.error ?? '')?.[1] ?? '';
    assert.equal(command, 'push -u company team/one');
    git(desktop, ...command.split(' '));
    assert.equal((await checkGitSyncStatus(desktop))?.ok, true);
  });

  test('a project without a remote: says to create one first', async () => {
    git(desktop, 'remote', 'remove', 'origin');
    await capture(desktop, N1);
    assert.match((await checkGitSyncStatus(desktop))?.error ?? '', /no remote repository yet.*git remote add origin.*git push -u origin main"/);
  });

  describe("fetching the others' notes", () => {
    const fetchHere = async (root = desktop) => {
      await fetchNotes({ root, notesDir: join(root, 'notes') });
      return getLastFetchStatus(root);
    };
    const here = (file: string) => existsSync(join(desktop, 'notes', file));
    const push = (root: string, file: string, text: string) => {
      writeFileSync(join(root, file), text);
      git(root, 'add', '.');
      git(root, 'commit', '-qm', `change ${file}`);
      git(root, 'push', '-q');
    };

    test('new, changed and archived notes arrive; my unsaved and staged work stays', async () => {
      await capture(laptop, N1);
      await capture(laptop, N2);
      writeFileSync(join(desktop, 'app.txt'), 'half-finished edit\n');
      writeFileSync(join(desktop, 'staged.txt'), 'staged\n');
      git(desktop, 'add', 'staged.txt');
      assert.equal((await fetchHere())?.ok, true);
      assert.ok(here(N1) && here(N2));

      writeFileSync(join(laptop, 'notes', N1), 'resolved\n');
      renameSync(join(laptop, 'notes', N2), join(laptop, 'notes', N2.replace('.md', '.read.md')));
      await capture(laptop, N3);
      assert.equal((await fetchHere())?.ok, true);
      assert.equal(textOf(join(desktop, 'notes', N1)), 'resolved\n');
      assert.ok(!here(N2) && here(N2.replace('.md', '.read.md')) && here(N3));
      assert.equal(git(desktop, 'status', '--porcelain'), 'M app.txt\nA  staged.txt');
      assert.equal(git(desktop, 'rev-parse', 'HEAD'), git(desktop, 'rev-parse', '@{u}'), 'no commit of its own');

      const before = git(desktop, 'rev-parse', 'HEAD');
      assert.equal((await fetchHere())?.ok, true);
      assert.equal(git(desktop, 'rev-parse', 'HEAD'), before, 'nothing new, nothing done');
    });

    test('with unpushed commits the branch stays as it is, and an amended change survives a rebase', async () => {
      writeFileSync(join(desktop, 'mine.txt'), 'one\n');
      git(desktop, 'add', '.');
      git(desktop, 'commit', '-qm', 'wip');
      const wip = git(desktop, 'rev-parse', 'HEAD');
      assert.equal((await fetchHere())?.ok, true, 'without new notes there is nothing to say');
      push(laptop, 'app.txt', 'v2\n');
      assert.equal((await fetchHere())?.ok, true, 'nor when only their code is new');
      await capture(laptop, N1);
      assert.match((await fetchHere())?.error ?? '', /not pushed.*git pull/);
      assert.equal(git(desktop, 'rev-parse', 'HEAD'), wip);
      assert.ok(!here(N1));

      writeFileSync(join(desktop, 'mine.txt'), 'two\n');
      git(desktop, 'commit', '-qa', '--amend', '--no-edit');
      git(desktop, 'pull', '-q', '--rebase');
      assert.equal(textOf(join(desktop, 'mine.txt')), 'two\n');
      assert.ok(here(N1));
      assert.equal((await fetchHere())?.ok, true);
      assert.doesNotMatch(log(), /wip/, 'fetching sends nothing');
    });

    test('no password program is started, and a remote that does not answer is named', async () => {
      const asked = join(base, 'asked').replaceAll('\\', '/');
      const askpass = join(base, 'askpass.sh').replaceAll('\\', '/');
      writeFileSync(askpass, `#!/bin/sh\ntouch '${asked}'\necho x\n`, { mode: 0o755 });
      let answer = true;
      const server = createServer((_req, res) => {
        if (answer) res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end();
      }).listen(0, '127.0.0.1');
      await once(server, 'listening');
      const saved = process.env['SSH_ASKPASS'];
      try {
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.git`;
        git(desktop, 'remote', 'set-url', 'origin', url);
        git(desktop, 'config', 'credential.helper', '');
        for (const where of ['core.askPass', 'SSH_ASKPASS']) {
          if (where === 'core.askPass') git(desktop, 'config', 'core.askPass', askpass);
          else {
            git(desktop, 'config', '--unset', 'core.askPass');
            process.env['SSH_ASKPASS'] = askpass;
          }
          await assert.rejects(promisify(execFile)('git', ['fetch'], { cwd: desktop, env: withoutAskpass() }));
          assert.ok(existsSync(asked), `${where}: git itself does ask`);
          rmSync(asked);
          assert.match((await fetchHere())?.error ?? '', /could not read Username|Authentication failed/i);
          assert.ok(!existsSync(asked), where);
        }
        answer = false;
        await fetchNotes({ root: desktop, notesDir: join(desktop, 'notes'), timeoutMs: 1500 });
        assert.match(getLastFetchStatus(desktop)?.error ?? '', /did not answer in time/);
      } finally {
        if (saved === undefined) delete process.env['SSH_ASKPASS'];
        else process.env['SSH_ASKPASS'] = saved;
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
      }
    });

    test("a teammate's code never comes along, and later notes wait for my pull", async () => {
      await capture(laptop, N1);
      push(laptop, 'app.txt', 'v2\n');
      assert.equal((await fetchHere())?.ok, true, 'code alone is no reason to say something');
      assert.ok(here(N1));
      await capture(laptop, N2);
      const status = await fetchHere();
      assert.match(status?.error ?? '', /newer notes.*git pull/);
      assert.ok(!here(N2));
      assert.equal(textOf(join(desktop, 'app.txt')), 'v1\n');

      git(desktop, 'pull', '-q');
      assert.ok(here(N2));
      assert.equal((await fetchHere())?.ok, true);
    });

    test('code in a merged side branch does not come along either', async () => {
      git(laptop, 'checkout', '-q', '-b', 'side');
      writeFileSync(join(laptop, 'app.txt'), 'side\n');
      git(laptop, 'commit', '-qam', 'side');
      git(laptop, 'checkout', '-q', 'main');
      await capture(laptop, N1);
      git(laptop, 'merge', '-q', '--no-edit', 'side');
      git(laptop, 'push', '-q');
      await fetchHere();
      assert.ok(here(N1));
      assert.equal(textOf(join(desktop, 'app.txt')), 'v1\n');
    });

    test('my own notes on the remote are not reported as missing', async () => {
      push(laptop, 'app.txt', 'v2\n');
      await capture(desktop, N1);
      ok(desktop);
      assert.equal((await fetchHere())?.error, undefined);
      assert.equal(textOf(join(desktop, 'app.txt')), 'v1\n');
    });

    test('a note I changed too is not overwritten', async () => {
      await capture(laptop, N1);
      await fetchHere();
      writeFileSync(join(desktop, 'notes', N1), 'my text\n');
      writeFileSync(join(laptop, 'notes', N1), 'their text\n');
      await capture(laptop, N2);
      const before = git(desktop, 'rev-parse', 'HEAD');
      assert.match((await fetchHere())?.error ?? '', /changed the same note.*git pull/);
      assert.equal(readFileSync(join(desktop, 'notes', N1), 'utf8'), 'my text\n');
      assert.equal(git(desktop, 'rev-parse', 'HEAD'), before);

      git(desktop, 'commit', '-qam', 'mine');
      assert.match((await fetchHere())?.error ?? '', /not pushed/);
      assert.equal(readFileSync(join(desktop, 'notes', N1), 'utf8'), 'my text\n');
      assert.equal(git(desktop, 'status', '--porcelain'), '');
    });

    test('hooks do not run, FETCH_HEAD stays, and nothing happens during a merge or rebase', async () => {
      hook(desktop, 'post-merge', 'touch hook-ran');
      git(desktop, 'fetch', '-q');
      const fetchHead = readFileSync(join(desktop, '.git', 'FETCH_HEAD'), 'utf8');
      await capture(laptop, N1);
      await fetchHere();
      assert.ok(here(N1));
      assert.ok(!existsSync(join(desktop, 'hook-ran')));
      assert.equal(readFileSync(join(desktop, '.git', 'FETCH_HEAD'), 'utf8'), fetchHead);

      await capture(laptop, N2);
      git(desktop, 'checkout', '-q', '--detach');
      assert.match((await fetchHere())?.error ?? '', /no branch/);
      git(desktop, 'checkout', '-q', 'main');
      git(desktop, 'checkout', '-q', '-b', 'side', 'HEAD~1');
      writeFileSync(join(desktop, 'side.txt'), 'x\n');
      git(desktop, 'add', 'side.txt');
      git(desktop, 'commit', '-qm', 'side');
      git(desktop, 'checkout', '-q', 'main');
      git(desktop, 'merge', '-q', '--no-commit', '--no-ff', 'side');
      const head = git(desktop, 'rev-parse', 'HEAD');
      assert.equal((await fetchHere())?.ok, false);
      assert.equal(git(desktop, 'rev-parse', 'HEAD'), head);
      assert.ok(existsSync(join(desktop, '.git', 'MERGE_HEAD')), 'my merge is still open');
      git(desktop, 'commit', '-qm', 'merged');
      assert.match((await fetchHere())?.error ?? '', /not pushed/);
      git(desktop, 'reset', '-q', '--hard', '@{u}~1');
      assert.equal((await fetchHere())?.ok, true);
      assert.ok(here(N2));
    });

    test('asked again and again, it fetches once a minute, and less often after a failure', async () => {
      const args = { root: desktop, notesDir: join(desktop, 'notes') };
      const now = Date.now();
      const first = fetchNotesIfDue(args);
      assert.ok(first);
      assert.equal(fetchNotesIfDue(args), null, 'one is running');
      await first;
      assert.equal(fetchNotesIfDue(args, now + 50_000), null);
      renameSync(join(base, 'remote.git'), join(base, 'gone.git'));
      const second = fetchNotesIfDue(args, now + 70_000);
      assert.ok(second);
      await second;
      assert.equal(getLastFetchStatus(desktop)?.ok, false);
      assert.equal(getLastGitSyncStatus(desktop), null, 'not reported as a failed sync');
      assert.equal(fetchNotesIfDue(args, now + 5 * 60_000), null);
      const third = fetchNotesIfDue(args, now + 11 * 60_000);
      assert.ok(third);
      await third;
    });
  });

  test('a folder that becomes a git repo later is picked up without a restart', async () => {
    const plain = join(base, 'plain');
    await capture(plain, N1);
    assert.equal(getLastGitSyncStatus(plain)?.error, NOT_A_GIT_REPO);
    git(plain, 'init', '-q');
    assert.equal(await isGitRepo(plain), true);
  });
});
