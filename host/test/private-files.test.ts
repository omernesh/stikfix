/** Private-file protection against REAL git. */

import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  committedFilesAdvice, committedPrivateFiles, excludePrivateFiles, privateFilesWarning, protectPrivateFiles,
} from '../src/private-files.js';

let root: string;
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const exclude = () => readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8');

describe('private files in a git repo', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'sfx-private-'));
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(root, '.stikfix-token'), 'secret');
    writeFileSync(join(root, '.stikfix-port'), '39240');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('git add -A no longer picks them up, and no tracked file changes', async () => {
    await excludePrivateFiles(root);
    git('add', '-A');
    assert.equal(git('status', '--porcelain'), '');
  });

  test('keeps what is already in the exclude file and adds nothing twice', async () => {
    appendFileSync(join(root, '.git', 'info', 'exclude'), 'mine.txt'); // no newline at the end
    await excludePrivateFiles(root);
    const once = exclude();
    await excludePrivateFiles(root);
    assert.equal(exclude(), once);
    assert.ok(once.includes('\nmine.txt\n.stikfix-token\n') || once.startsWith('mine.txt\n.stikfix-token\n'));
  });

  test('works when the project is a subfolder of the repo', async () => {
    const sub = join(root, 'packages', 'web');
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, '.stikfix-token'), 'secret');
    await excludePrivateFiles(sub);
    git('add', '-A');
    assert.equal(git('status', '--porcelain'), '');
  });

  test('already committed: warns, touches nothing, and clears once the owner fixes it', async () => {
    git('add', '-f', '.stikfix-token');
    git('commit', '-qm', 'oops');
    await protectPrivateFiles(root);
    assert.match((await privateFilesWarning(root)) ?? '', /git rm --cached \.stikfix-token"/);
    assert.equal(git('ls-files'), '.stikfix-token');
    assert.equal(readFileSync(join(root, '.stikfix-token'), 'utf8'), 'secret');

    git('rm', '-q', '--cached', '.stikfix-token');
    assert.equal(await privateFilesWarning(root), null);
  });

  test('not a git repo: does nothing', async () => {
    rmSync(join(root, '.git'), { recursive: true, force: true });
    await protectPrivateFiles(root);
    assert.deepEqual(await committedPrivateFiles(root), []);
    assert.equal(existsSync(join(root, '.git')), false);
  });

  test('the advice asks for a new token only when the token was committed', () => {
    assert.match(committedFilesAdvice(['.stikfix-token'], '/p'), /restart the host/);
    assert.doesNotMatch(committedFilesAdvice(['.stikfix-port'], '/p'), /restart the host/);
  });
});
