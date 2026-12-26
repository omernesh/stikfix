import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explainFetchError, explainSyncError } from '../git-error.js';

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
    ["fatal: unable to access 'https://example.com/a.git/': Operation too slow. Less than 1 bytes/sec transferred the last 90 seconds", /internet connection/],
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
      'the remote does not have this branch yet. Run "git push -u ${to} ${name}" once, then notes sync by themselves',
      'this project has no remote repository yet. Create an empty one, for example on GitHub',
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
    // Hosts up to 1.11.0 said this; one of them may still be running.
    assert.equal(explainSyncError('this branch has no upstream. Run "git push -u" once').details, undefined);
    assert.match(explainSyncError('Not synced: git sync is on for /a, but this note went to /b').text, /went to \/b\.$/);
  });

  test('passwords in addresses are hidden', () => {
    const { details } = explainSyncError("fatal: unable to access 'https://me:s3cret@example.com/a.git/': Could not resolve host");
    assert.ok(!details!.includes('s3cret'));
    assert.ok(details!.includes('https://***@example.com/a.git/'));
  });

  const hidden = [
    'https://me:p@FAKE@example.com/d', 'https://me:p/FAKE@example.com/d', 'https://FAKE@example.com/d', 'https://me:1/2/FAKE@example.com:8443/d',
    ...['private_token', 'access_token', 'token', 'pat', 'pwd', 'jwt', 'sig', 'api_key'].flatMap((name) => [
      `https://example.com/a?${name}=FAKE`, `'https://example.com/a.git?a=1&${name}=FAKE&x=1': Could not`, `https://example.com/#${name}=FAKE`,
    ]),
    'Authorization: Bearer FAKE', 'authorization: Basic FAKE', '"Authorization": "token FAKE"', 'got bearer FAKE from the hook',
    'GITHUB_TOKEN=FAKE', 'remote: MY_SECRET_2=FAKE', 'export DB_PASSWORD="two FAKE words"', "AWS_SECRET_ACCESS_KEY='FAKE'", 'secretKey = FAKE',
    '"api_key": "FAKE"', 'password: FAKE', 'user[password]=FAKE', 'curl --token FAKE', 'TOKEN=a&FAKE', "PASSWORD=it's;FAKE",
    ...['ghp_', 'gho_', 'ghs_', 'ghu_', 'ghr_', 'github_pat_', 'glpat-', 'npm_', 'sk-', 'xoxb-', 'xoxp-', 'AKIA'].flatMap((start) => [
      `found ${start}FAKE in a.md`, `"${start}abc_FAKE"`, `a.md:3:${start}12FAKE`,
    ]),
    'eyJhbGciOi.FAKE.FAKE',
  ];
  test('passwords and tokens are hidden, wherever they stand', () => {
    for (const secret of hidden) {
      const { text, details } = explainSyncError(`lint failed\n${secret}\nthe reason`);
      assert.ok(!`${text}${details}`.includes('FAKE'), `${secret} -> ${details}`);
      assert.ok(details!.startsWith('lint failed\n') && details!.endsWith('\nthe reason'), details);
    }
  });

  test('what is no secret stays readable', () => {
    for (const plain of [
      'PATH=/usr/bin', 'remote: path: notes/0002-a.md:4', 'see https://example.com/@name/a and git@example.com:a/b.git',
      'the task-list, disk-full', 'Host key verification failed.', 'gpg: signing failed: No secret key', 'author=me',
    ]) assert.equal(explainSyncError(plain).details, plain);
  });

  test('a cut never leaves a secret without the word that shows it', () => {
    for (const secret of ['Authorization: Basic FAKE', 'Bearer FAKE', 'token = FAKE', 'https://me:FAKE@example.com', 'ghp_FAKE']) {
      for (const space of [' ', '\n']) {
        for (let after = 9_900; after < 10_100; after++) {
          // Many short secrets behind it, which get shorter when hidden: the start stays visible.
          const filler = `${space}a ghp_${'x'.repeat(200)}`.repeat(60).slice(-after);
          const { details } = explainSyncError(`${'word '.repeat(50)}${secret}${filler}`);
          assert.ok(!details!.includes('FAKE'), `${secret} ${after}: ${details!.slice(0, 80)}`);
        }
      }
    }
  });

  test('long texts take no time', () => {
    const n = 100_000;
    for (const long of ['x', 'a.', 'token', 'token-', '-', 'a://', 'eyJ', 'key=', '"', ' ', '\n', 'path: ', 'permission to ', 'repository ', 'word ', 'bearer ', `${'y'.repeat(499)} `]) {
      const start = performance.now();
      const { details } = explainSyncError(`${long.repeat(n / long.length)}\nGITHUB PUSH PROTECTION ${long.repeat(9_000 / long.length)}\nthe reason`);
      const took = performance.now() - start;
      assert.ok(took < 500, `${JSON.stringify(long.slice(0, 20))}: ${Math.round(took)} ms`);
      assert.ok(details!.endsWith(' reason') && details!.length <= 2001);
    }
  });

  // As GitHub documents it: "Working with push protection from the command line".
  const blocked = (...paths: string[]) => [
    'remote: error: GH013: Repository rule violations found for refs/heads/main.',
    'remote:',
    'remote: - GITHUB PUSH PROTECTION',
    'remote:   Resolve the following violations before pushing again',
    'remote:   - Push cannot contain secrets',
    'remote:     —— GitHub Personal Access Token ——————————————————————',
    'remote:      locations:',
    ...paths.flatMap((path) => ['remote:        - commit: 8728dbe67', `remote:          path: ${path}   `]),
    'remote:      (?) To push, remove secret from commit(s) or follow this URL to allow the secret.',
    'remote:      https://github.com/a/b/security/secret-scanning/unblock-secret/abc',
    ' ! [remote rejected] main -> main (push declined due to repository rule violations)',
  ].join('\n');

  test('a secret that GitHub found is named with its file, and no other branch is suggested', () => {
    const { text, details } = explainSyncError(blocked('notes/0002-a.md:12', 'notes/0002-a.md:14'));
    assert.match(text, /secret.* in notes\/0002-a\.md and refused/);
    assert.doesNotMatch(text, /another branch/);
    assert.match(details!, /unblock-secret\/abc/);
    assert.match(explainSyncError(blocked('a.md:1', 'b.md:1', 'c.md:1')).text, /in a\.md and b\.md and 1 more and/);
    assert.match(explainSyncError(blocked()).text, /in your notes and/);
  });

  test('another rule of GitHub is about the branch', () => {
    const { text } = explainSyncError('remote: error: GH013: Repository rule violations found for refs/heads/main.\nremote: - Changes must be made through a pull request.');
    assert.match(text, /another branch/);
  });

  test('of a very long text the end is kept', () => {
    const { details } = explainSyncError('x'.repeat(9000) + ' the reason');
    assert.ok(details!.length < 2100 && details!.endsWith('the reason'));
  });
});

describe('explainFetchError', () => {
  test('does not speak of the next note', () => {
    for (const raw of ['fatal: could not resolve host', "Unable to create '/x/index.lock': File exists", 'no branch is checked out', 'You have unmerged files']) {
      assert.match(explainSyncError(raw).text, /next note/);
      assert.doesNotMatch(explainFetchError(raw).text, /next note/);
    }
    assert.equal(explainFetchError('no branch is checked out').text, 'No branch is checked out. Check one out.');
    assert.match(explainFetchError('newer notes came after changes to the code. Run "git pull" to get both').text, /^Newer notes .* both\.$/);
    assert.equal(explainFetchError('newer notes wait, because x. Run "git pull" to get the notes').details, undefined);
    assert.equal(explainFetchError('the remote did not answer in time. stikfix tries again by itself').text, 'The remote did not answer in time. stikfix tries again by itself.');
  });
});
