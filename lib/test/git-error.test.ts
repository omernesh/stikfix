import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explainSyncError } from '../git-error.js';

describe('explainSyncError', () => {
  // Real messages of git, shortened where they repeat.
  const cases: Array<[string, RegExp]> = [
    ["Author identity unknown\n\n*** Please tell me who you are.\n\nRun\n\n  git config --global user.email \"you@example.com\"\n\nfatal: unable to auto-detect email address (got 'a@b.(none)')", /does not know who you are/],
    ["remote: Invalid username or token.\nfatal: Authentication failed for 'https://example.com/a.git/'", /sign in/],
    ["fatal: could not read Username for 'https://example.com': terminal prompts disabled", /sign in/],
    ['git@example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.', /sign in/],
    ['remote: error: GH006: Protected branch update failed for refs/heads/main.\n ! [remote rejected] main -> main (protected branch hook declined)', /another branch/],
    ["remote: Repository not found.\nfatal: repository 'https://example.com/a.git/' not found", /did not find/],
    ["remote: Permission to a/b.git denied to c.\nfatal: unable to access 'https://example.com/a/b.git/': The requested URL returned error: 403", /write access/],
    ["fatal: unable to access 'https://example.com/a.git/': Could not resolve host: example.com", /internet connection/],
    ['ssh: connect to host example.com port 22: Connection timed out\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights', /internet connection/],
    ["fatal: Unable to create '/a/.git/index.lock': File exists.\n\nAnother git process seems to be running in this repository", /Another git program/],
    ['error: gpg failed to sign the data\nfatal: failed to write commit object', /sign the commit/],
    ["fatal: detected dubious ownership in repository at '/a'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /a", /does not trust/],
    ['fatal: cannot do a partial commit during a merge.', /merge is not finished/],
    ['The following paths are ignored by one of your .gitignore files:\nnotes', /\.gitignore/],
    ['lint failed: 3 problems', /does not know/],
  ];
  for (const [raw, expected] of cases) {
    test(raw.split('\n')[0], () => {
      const { text, details } = explainSyncError(raw);
      assert.match(text, expected);
      assert.equal(details, raw);
    });
  }

  test("the host's own sentences are shown without details", () => {
    const own = [
      'this branch has no upstream. Run "git push -u" once, then notes sync by themselves',
      'the remote does not have this branch yet. Run "git push -u" once',
      'this branch and the remote share no history',
      'the same note was changed on another computer too. Run "git pull"; the next note then syncs both',
      'no branch is checked out',
      'the branch was switched while the note was being committed. It is committed on the other branch',
      'git is still busy, maybe with a commit hook or a signing prompt',
    ];
    const source = readFileSync('host/src/git-sync.ts', 'utf8');
    for (const raw of own) {
      assert.ok(source.includes(raw), `the host no longer says: ${raw}`);
      const { text, details } = explainSyncError(raw);
      assert.equal(details, undefined);
      assert.match(text, /^[A-Z].*[^.]\.$/);
    }
    assert.match(explainSyncError('Not synced: git sync is on for /a, but this note went to /b').text, /went to \/b\.$/);
  });

  test('passwords in addresses are hidden', () => {
    const { details } = explainSyncError("fatal: unable to access 'https://me:s3cret@example.com/a.git/': Could not resolve host");
    assert.ok(!details!.includes('s3cret'));
    assert.ok(details!.includes('https://***@example.com/a.git/'));
  });

  test('of a very long text the end is kept', () => {
    const { details } = explainSyncError('x'.repeat(9000) + ' the reason');
    assert.ok(details!.length < 2100 && details!.endsWith('the reason'));
  });
});
