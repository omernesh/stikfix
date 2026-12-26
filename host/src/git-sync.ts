/**
 * Opt-in git-sync for stikfix-host.
 *
 * When git-sync is enabled, after a note's .md + screenshots are written AND the
 * HTTP 200 is already sent, the host commits ONLY the notes/ folder and pushes —
 * non-blocking, so Send stays instant. Default (git-sync OFF) = no git calls at all;
 * this module is never even imported into the hot path unless a sync is requested
 * (server.ts fires gitSyncNote only when doSync is true) and isGitRepo is only
 * queried by /status.
 *
 * Security invariant (matches host/src/folder-picker.ts and
 * host/src/bootstrap/register.ts): ALL shell-outs go through
 * execFile('git', [argArray], { cwd: root }) — NEVER exec, NEVER shell:true, and
 * NEVER string-interpolate user input into a command. Arg arrays only. The commit
 * message is a fixed `stikfix: note NNNN` (NNNN = digits) passed as a single arg
 * element, so command injection is impossible.
 *
 * Bringing in teammates' notes (fetchNotes, also opt-in) is at the end of this file.
 *
 * Node builtins only — no WXT, no Chrome imports.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Injectable execFile shape (promisified). The real default is
 * promisify(execFile); unit tests inject a fake so no real git is spawned.
 * A non-zero git exit rejects with an error carrying `code`, `stdout`, `stderr`.
 */
export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string>; timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

/** Recorded when sync is on but the folder is not a repo: nothing to sync, not a failure to report. */
export const NOT_A_GIT_REPO = 'not a git repository';

export interface GitSyncStatus {
  ok: boolean;
  error?: string;
  /** Not a failure: the notes are committed and go out with the owner's own next push. */
  waiting?: true;
  /** The notes are committed but not on the remote, and nothing of the owner's holds them back. */
  unsent?: true;
  at: number;
}

const execFileP = promisify(execFile);

/**
 * Pushing and fetching may stall on a dead connection, so they end eventually.
 * Nothing else has a time limit: killing `git add` or `git commit` midway, for
 * example during a slow pre-commit hook, leaves .git/index.lock behind and breaks
 * the owner's own git commands.
 */
const NETWORK_TIMEOUT_MS = 30 * 60_000;

/** After this long the status says so; git itself keeps running. */
const BUSY_AFTER_MS = 5 * 60_000;
const GIT_BUSY = 'git is still busy, maybe with a commit hook or a signing prompt. Notes are saved and will sync when it finishes';

/**
 * Run git unattended: never wait for a password on a terminal nobody sees, and
 * keep messages in English so they can be recognized.
 */
export const runGit: ExecFileFn = (file, args, { cwd, env, timeout }) =>
  execFileP(file, [...args], {
    cwd,
    encoding: 'utf8',
    timeout: timeout ?? 0,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env },
  });

// ---------------------------------------------------------------------------
// Module-level state
// ---------------------------------------------------------------------------

/** Roots known to be git work trees. A "no" is not kept: the owner may run `git init`. */
const knownRepos = new Set<string>();

/** Result of the most recent git-sync attempt per root — one host can serve several folders. */
const statusByRoot = new Map<string, GitSyncStatus>();
/** Where to look whether notes that did not go out have been pushed meanwhile. */
const unpushedIn = new Map<string, { repo: Repo; branch: string }>();
/** Root of the most recent attempt, for callers that do not ask about a specific one. */
let lastRoot: string | null = null;

function record(root: string, status: Omit<GitSyncStatus, 'at'>): void {
  statusByRoot.set(root, { ...status, at: Date.now() });
  unpushedIn.delete(root);
  lastRoot = root;
}

/**
 * Serialize all git operations through a promise-chain queue (mutex): each
 * gitSyncNote call chains after the previous so concurrent notes never race git.
 * Never rejects — the chain always continues.
 */
let gitQueue: Promise<void> = Promise.resolve();

// ---------------------------------------------------------------------------
// isGitRepo — cached "is <root> inside a git work tree"
// ---------------------------------------------------------------------------

/**
 * Return true iff `git rev-parse --is-inside-work-tree` (cwd=root) exits 0 and
 * prints "true". A yes is cached per root so /status calls are cheap.
 */
export async function isGitRepo(
  root: string,
  execFileFn: ExecFileFn = runGit,
): Promise<boolean> {
  if (knownRepos.has(root)) return true;

  let result = false;
  try {
    const { stdout } = await execFileFn('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root });
    result = stdout.trim() === 'true';
  } catch {
    result = false;
  }

  if (result) knownRepos.add(root);
  return result;
}

// ---------------------------------------------------------------------------
// getLastGitSyncStatus — read the most recent attempt (for /status)
// ---------------------------------------------------------------------------

export function getLastGitSyncStatus(root: string | null = lastRoot): GitSyncStatus | null {
  return (root !== null && statusByRoot.get(root)) || null;
}

/**
 * The same, but asks git what may have changed since: notes that did not go out and that
 * the owner has pushed are fine now. And a host that was restarted still finds notes that
 * did not go out; `notesDir` is where to look then, and `at` is 0, because no sync took place.
 */
export async function checkGitSyncStatus(root: string, notesDir?: string): Promise<GitSyncStatus | null> {
  const where = unpushedIn.get(root);
  if (where && !(await where.repo.hasUnpushedNotes(where.branch)) && unpushedIn.get(root) === where) {
    // Keeps its time: this is about the notes from then. The next note may be on its way right now.
    statusByRoot.set(root, { ok: true, at: statusByRoot.get(root)?.at ?? 0 });
    unpushedIn.delete(root);
  }
  const last = getLastGitSyncStatus(root);
  if (last || !notesDir || !existsSync(notesDir) || !(await isGitRepo(root))) return last;
  const left = await Repo.open(runGit, notesDir).then((repo) => repo.notesLeft()).catch(() => null);
  return getLastGitSyncStatus(root) ?? (left && { ok: true, ...left, at: 0 });
}

/** Record that a requested sync did not run, and why. */
export function recordSkippedSync(root: string, error: string): void {
  record(root, { ok: false, error });
}

// ---------------------------------------------------------------------------
// Publishing — push notes, and only notes
// ---------------------------------------------------------------------------

/** Did the remote refuse the push because it has commits we do not? */
function isRejectedPush(err: unknown): boolean {
  const text = String((err as { stderr?: string }).stderr ?? '').toLowerCase();
  return text.includes('fetch first') || text.includes('non-fast-forward') || text.includes('cannot lock ref');
}

/** Where `git push` would send the current branch, and the local copy of that branch. */
interface PushTarget {
  remote: string;
  ref: string;
  tracking: string;
}

/** All plumbing runs at the top of the work tree, where git paths need no prefix. */
class Repo {
  private constructor(
    private readonly run: ExecFileFn,
    readonly top: string,
    /** Notes folder relative to `top`, '/'-separated, no trailing slash. */
    readonly notes: string,
  ) {}

  static async open(run: ExecFileFn, notesDir: string): Promise<Repo> {
    // Asked from inside the notes folder, so git itself resolves links and case.
    const ask = async (flag: string) =>
      (await run('git', ['rev-parse', flag], { cwd: notesDir })).stdout.replace(/\r?\n$/, '');
    return new Repo(run, await ask('--show-toplevel'), (await ask('--show-prefix')).replace(/\/$/, ''));
  }

  async git(args: string[], env?: Record<string, string>, timeout?: number): Promise<string> {
    const network = timeout !== undefined || args[0] === 'push' || args[0] === 'fetch';
    const { stdout } = await this.run('git', args, {
      cwd: this.top,
      ...(env ? { env } : {}),
      ...(network ? { timeout: timeout ?? NETWORK_TIMEOUT_MS } : {}),
    });
    return stdout.trim();
  }

  /** Same, but `null` when git exits non-zero. */
  async ask(args: string[]): Promise<string | null> {
    return this.git(args).catch(() => null);
  }

  /** Build a tree in a throwaway index, so the owner's own index is never involved. */
  async buildTree(fill: (git: (...args: string[]) => Promise<string>) => Promise<void>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'stikfix-index-'));
    try {
      const env = { GIT_INDEX_FILE: join(dir, 'index') };
      await fill((...args) => this.git(args, env));
      return await this.git(['write-tree'], env);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async commitTree(tree: string, parents: string[], message: string): Promise<string> {
    const sign = (await this.ask(['config', '--type=bool', 'commit.gpgsign'])) === 'true' ? ['-S'] : [];
    return this.git(['commit-tree', ...sign, tree, ...parents.flatMap((p) => ['-p', p]), '-m', message]);
  }

  /** Unpushed notes on a branch. Without a branch on the remote that is all of them; false if the branch is gone. */
  async hasUnpushedNotes(branch: string): Promise<boolean> {
    if (!(await this.ask(['rev-parse', '--verify', '-q', branch]))) return false;
    const target = await this.pushTarget(branch).catch(() => null);
    return !target || (await this.ask(['rev-list', '-n', '1', `${target.tracking}..${branch}`, '--', `:(top,literal)${this.notes}`])) !== '';
  }

  /** Did the owner change anything but notes since the remote? */
  async hasOwnWork(base: string, head: string, remoteHead: string): Promise<boolean> {
    // The second question catches edits made inside a merge commit.
    return !!(
      (await this.git(['rev-list', '-n', '1', '--no-merges', '--full-history', `${remoteHead}..${head}`, ...this.outsideNotes])) ||
      (await this.git(['diff-tree', '-r', '--name-only', base, head, ...this.outsideNotes]))
    );
  }

  /** Notes on the current branch that are not on the remote: do they wait for the owner's push? */
  async notesLeft(): Promise<{ waiting: true } | { unsent: true } | null> {
    const branch = await this.ask(['symbolic-ref', '-q', 'HEAD']);
    const target = branch && (await this.pushTarget(branch).catch(() => null));
    if (!branch || !target || !(await this.hasUnpushedNotes(branch))) return null;
    const base = (await this.ask(['merge-base', target.tracking, branch]))?.split('\n')[0];
    if (!base) return null;
    return (await this.hasOwnWork(base, branch, target.tracking)) ? { waiting: true } : { unsent: true };
  }

  /** Everything but the notes folder, as arguments for git. */
  get outsideNotes(): string[] {
    return ['--', ':/', `:(top,exclude,literal)${this.notes}`];
  }

  /** What to do about a branch the remote does not have. A bare "git push -u" fails then, so name both. */
  async firstPush(branch: string, remote?: string): Promise<string> {
    const name = branch.replace(/^refs\/heads\//, '');
    const remotes = ((await this.ask(['remote'])) ?? '').split(/\r?\n/).filter(Boolean);
    const to = remote ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
    if (!to) {
      return 'this project has no remote repository yet. Create an empty one, for example on GitHub. ' +
        `Then run "git remote add origin <its address>" and "git push -u origin ${name}" once`;
    }
    return `the remote does not have this branch yet. Run "git push -u ${to} ${name}" once, then notes sync by themselves`;
  }

  async pushTarget(branch: string): Promise<PushTarget> {
    const format = ['push:remotename', 'push', 'upstream', 'upstream:remoteref'].map((f) => `%(${f})`).join('%00');
    const [remote, push, upstream, upstreamRef] = (await this.git(['for-each-ref', `--format=${format}`, branch])).split('\0');
    if (!remote || !push) throw new Error(await this.firstPush(branch));
    return { remote, tracking: push, ref: push === upstream ? upstreamRef : branch };
  }
}

/**
 * Publish everything under notes/ and nothing else. Never touches the owner's
 * index or working tree, and never pushes a commit of theirs.
 *
 * Usually the local branch holds nothing unpublished but notes, and is pushed as
 * it is. If the owner has unpushed work, nothing is pushed: the notes are committed
 * on the branch and go out with the owner's next push. Publishing them apart would
 * need a merge commit on top of the owner's commits, and a change they then add with
 * `git commit --amend` would be dropped by their next `git pull --rebase`.
 *
 * Everything here names `branch` (a full ref), never HEAD: the owner may check out
 * another branch while a push is running.
 */
async function publishNotes(repo: Repo, branch: string): Promise<'published' | 'waiting'> {
  const target = await repo.pushTarget(branch);
  const head = await repo.git(['rev-parse', branch]);

  for (let attempt = 0; ; attempt++) {
    const remoteHead = await repo.ask(['rev-parse', '--verify', '-q', `${target.tracking}^{commit}`]);
    if (!remoteHead) throw new Error(await repo.firstPush(branch, target.remote));
    const base = (await repo.ask(['merge-base', remoteHead, head]))?.split('\n')[0];
    if (!base) throw new Error('this branch and the remote share no history');

    if (await repo.hasOwnWork(base, head, remoteHead)) return 'waiting';
    const publish = base === remoteHead ? head : await mergeNotes(repo, base, remoteHead, head);
    try {
      await repo.git(['push', target.remote, `${publish}:${target.ref}`]);
    } catch (err) {
      if (attempt >= 2 || !isRejectedPush(err)) throw err;
      await repo.git(['fetch', target.remote]);
      continue;
    }
    return 'published';
  }
}

/** Combine the notes with what others pushed, file by file, without a checkout. */
async function mergeNotes(repo: Repo, base: string, remoteHead: string, notesTip: string): Promise<string> {
  let tree: string;
  try {
    tree = await repo.buildTree(async (git) => {
      await git('read-tree', '-i', '-m', '--aggressive', base, remoteHead, notesTip);
    });
  } catch {
    // write-tree refuses while a file was changed on both sides.
    throw new Error('the same note was changed on another computer too. Run "git pull"; the next note then syncs both');
  }
  return repo.commitTree(tree, [remoteHead, notesTip], 'stikfix: sync notes');
}

// ---------------------------------------------------------------------------
// gitSyncNote — commit ONLY notes/ and push (queued, never rejects)
// ---------------------------------------------------------------------------

/**
 * Heuristic: did this git error mean "there was nothing to commit"? git commit
 * exits 1 with a clean tree and prints "nothing to commit" / "no changes added".
 */
function isNothingToCommit(err: unknown): boolean {
  const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
  const text = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`.toLowerCase();
  return (
    text.includes('nothing to commit') ||
    text.includes('no changes added to commit') ||
    text.includes('nothing added to commit')
  );
}

/**
 * Sync a single note to git: add → commit (pathspec-limited to notes/) → push.
 *
 * Behavior:
 *  1. Not a git repo → record {ok:false, error:'not a git repository'} and return
 *     (does NOT throw).
 *  2. `git add -- <notesDir>` — stage only the note files.
 *  3. `git commit -m "stikfix: note <NNNN>" -- <notesDir>` — pathspec-limited so it
 *     commits ONLY notes/, never the owner's other staged/unstaged code. A
 *     "nothing to commit" exit is treated as OK/no-op, not an error.
 *  4. Push the notes, unless the owner has unpushed commits of their own: then the
 *     notes wait for the owner's push (see publishNotes). A failure is recorded; the
 *     commit is already local and safe.
 *  5. Full success → record {ok:true}, with `waiting` if the notes wait.
 *
 * Serialized through a module-level queue; catches ALL errors internally so it can
 * be fired non-awaited without ever crashing the host.
 */
export function gitSyncNote(args: {
  root: string;
  notesDir: string;
  serial: number;
  execFileFn?: ExecFileFn;
  busyAfterMs?: number;
}): Promise<void> {
  const { root, notesDir, serial } = args;
  const run = args.execFileFn ?? runGit;

  // A hook or signing prompt may never return, and then every later note waits too.
  // Killing git would leave its lock behind, so say what is going on instead.
  const busy = setTimeout(() => record(root, { ok: false, error: GIT_BUSY }), args.busyAfterMs ?? BUSY_AFTER_MS);
  busy.unref();

  // Chain onto the queue; the wrapped body never rejects.
  const next = gitQueue.then(async () => {
    let unpushed: { repo: Repo; branch: string } | undefined;
    try {
      if (!(await isGitRepo(root, run))) {
        record(root, { ok: false, error: NOT_A_GIT_REPO });
        return;
      }

      // Branch and paths are pinned before the commit: the owner may switch branches at
      // any time, and that can even remove the notes folder.
      const repo = await Repo.open(run, notesDir);
      const quiet = (...a: string[]) => run('git', a, { cwd: root }).then((r) => r.stdout.trim(), () => '');
      const branch = await quiet('symbolic-ref', 'HEAD');
      const before = branch && (await quiet('rev-parse', '--verify', '-q', branch));

      // Stage only the notes dir (absolute path is fine with cwd=root).
      // Files that are still being written, or that an ended host left behind, stay out.
      await run('git', ['add', '--', notesDir, ':(exclude,glob)**/.*.tmp'], { cwd: root });

      // Pathspec-limited commit — fixed message, NNNN = zero-padded serial digits.
      const message = `stikfix: note ${String(serial).padStart(4, '0')}`;
      try {
        await run('git', ['commit', '-m', message, '--', notesDir], { cwd: root });
      } catch (commitErr) {
        if (isNothingToCommit(commitErr)) {
          // Already committed. Whether it also went out is what the last status says.
          if (unpushedIn.has(root)) return;
          const left = branch ? await repo.notesLeft() : null;
          record(root, { ok: true, ...left });
          if (left) unpushedIn.set(root, { repo, branch });
          return;
        }
        throw commitErr;
      }

      if (!branch) throw new Error('no branch is checked out');
      if ((await repo.git(['rev-parse', '--verify', '-q', branch])) === before) {
        throw new Error('the branch was switched while the note was being committed. It is committed on the other branch');
      }
      unpushed = { repo, branch };
      if ((await publishNotes(repo, branch)) === 'waiting') {
        record(root, { ok: true, waiting: true });
        unpushedIn.set(root, unpushed);
      } else {
        record(root, { ok: true });
      }
    } catch (err) {
      const e = err as { message?: string; stderr?: string };
      const detail = (e.stderr && e.stderr.trim()) || e.message || String(err);
      record(root, { ok: false, error: detail });
      if (unpushed) unpushedIn.set(root, unpushed);
    } finally {
      clearTimeout(busy);
    }
  });

  // Keep the queue alive even if something unexpected escapes (it shouldn't).
  gitQueue = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// fetchNotes — bring in notes that others pushed (opt-in)
// ---------------------------------------------------------------------------

/** The browser asks every few seconds while Review Mode is on; the remote is asked this often. */
const FETCH_EVERY_MS = 60_000;
/** After a failure wait longer: some servers lock an account that keeps failing to sign in. */
const FETCH_AGAIN_MS = 10 * 60_000;
/** Notes that are being sent wait for a fetch, so a dead connection must not hold them long. */
const FETCH_TIMEOUT_MS = 2 * 60_000;

/**
 * Nobody asked for this at this moment, so no window may pop up and ask for a password.
 * An empty GIT_ASKPASS also turns off core.askPass and SSH_ASKPASS, which git asks after it.
 */
const NO_QUESTIONS = { GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never' };

/** Without questions ssh ends by itself. An ssh command of the owner's stays: it may be another program. */
async function quietSsh(repo: Repo): Promise<Record<string, string>> {
  const own = process.env['GIT_SSH_COMMAND'] || process.env['GIT_SSH'] || (await repo.ask(['config', 'core.sshCommand']));
  return own ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=60 -o ServerAliveInterval=30' };
}

/**
 * On Windows, ending git leaves the program behind that talks to the remote. So git, like ssh
 * above, gives up a dead connection by itself before FETCH_TIMEOUT_MS.
 */
const GIVE_UP = ['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=90'];

const fetchByRoot = new Map<string, { status: GitSyncStatus | null; notBefore: number }>();

export function getLastFetchStatus(root: string): GitSyncStatus | null {
  return fetchByRoot.get(root)?.status ?? null;
}

/** fetchNotes, unless this folder's turn has not come yet. Returns at once, never throws. */
export function fetchNotesIfDue(args: { root: string; notesDir: string }, now = Date.now()): Promise<void> | null {
  const last = fetchByRoot.get(args.root);
  if (last && now < last.notBefore) return null;
  fetchByRoot.set(args.root, { status: last?.status ?? null, notBefore: Infinity });
  return fetchNotes(args);
}

/**
 * Fetch, then take over notes that others pushed, and nothing else: up to the first
 * commit that changes anything outside notes/. Their code comes only with the owner's own
 * `git pull`.
 *
 * The branch only moves forward along commits that are on the remote. With unpushed commits
 * that would take a commit of our own on top of the owner's, and their next
 * `git commit --amend` would end up in it. So then the notes wait for their pull.
 *
 * The files change with `git merge --ff-only`: git itself refuses, before it touches
 * anything, if a file the owner has changed would be overwritten.
 */
export function fetchNotes(args: { root: string; notesDir: string; timeoutMs?: number }): Promise<void> {
  const { root, notesDir } = args;
  const next = gitQueue.then(async () => {
    let error: string | undefined;
    try {
      if (await isGitRepo(root)) {
        await mkdir(notesDir, { recursive: true }); // git doesn't keep an empty folder
        error = await takeOverNotes(await Repo.open(runGit, notesDir), args.timeoutMs ?? FETCH_TIMEOUT_MS);
      } else {
        error = NOT_A_GIT_REPO;
      }
    } catch (err) {
      const e = err as { message?: string; stderr?: string; killed?: boolean };
      error = e.killed ? NO_ANSWER : e.stderr?.trim() || e.message || String(err);
    }
    const at = Date.now();
    const wait = error === undefined || error === CODE_FIRST || error === UNPUSHED ? FETCH_EVERY_MS : FETCH_AGAIN_MS;
    fetchByRoot.set(root, { status: { ok: error === undefined, ...(error ? { error } : {}), at }, notBefore: at + wait });
  });
  gitQueue = next.catch(() => {});
  return next;
}

const CODE_FIRST = 'newer notes came after changes to the code. Run "git pull" to get both';
const UNPUSHED = 'newer notes wait, because you have commits that are not pushed. Run "git pull" to get the notes';
const NO_ANSWER = 'the remote did not answer in time. stikfix tries again by itself. If the project is very large, run "git pull" once';

/** Returns what is still missing, if anything. */
async function takeOverNotes(repo: Repo, timeoutMs: number): Promise<string | undefined> {
  const branch = await repo.ask(['symbolic-ref', '-q', 'HEAD']);
  if (!branch) return 'no branch is checked out';
  const target = await repo.pushTarget(branch);
  // Not into FETCH_HEAD: the owner may be between "git fetch" and "git merge FETCH_HEAD".
  await repo.git([...GIVE_UP, 'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', target.remote, target.ref], { ...NO_QUESTIONS, ...(await quietSsh(repo)) }, timeoutMs);

  const head = await repo.git(['rev-parse', branch]);
  const remoteHead = await repo.git(['rev-parse', '--verify', '-q', `${target.tracking}^{commit}`]);
  const base = (await repo.ask(['merge-base', remoteHead, head]))?.split('\n')[0];
  if (!base) return 'this branch and the remote share no history';
  if (base === remoteHead) return undefined;

  const notesMissing = () =>
    repo.git(['rev-list', '-n', '1', '--no-merges', `${branch}..${remoteHead}`, '--', `:(top,literal)${repo.notes}`]);
  if (base !== head) return (await notesMissing()) ? UNPUSHED : undefined;

  const code = await repo.git(['rev-list', '--first-parent', '--reverse', `${head}..${remoteHead}`, ...repo.outsideNotes]);
  const tip = code ? await repo.ask(['rev-parse', '--verify', '-q', `${code.split('\n')[0]}^1`]) : remoteHead;
  if (tip) await takeOver(repo, branch, head, tip);

  return code && (await notesMissing()) ? CODE_FIRST : undefined;
}

async function takeOver(repo: Repo, branch: string, head: string, tip: string): Promise<void> {
  if (tip === head || (await repo.ask(['merge-base', '--is-ancestor', head, tip])) === null) return;
  // A merged side branch may still bring code along.
  if (await repo.git(['diff-tree', '-r', '--name-only', head, tip, ...repo.outsideNotes])) return;

  if ((await repo.ask(['symbolic-ref', '-q', 'HEAD'])) !== branch) return; // switched meanwhile: next time
  try {
    // The owner's hooks are for their own pulls. No autostash: their changes stay where they are.
    await repo.git(['-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', 'merge', '-q', '--ff-only', '--no-autostash', tip]);
  } catch (err) {
    const said = String((err as { stderr?: string }).stderr ?? '');
    if (/not possible to fast-forward|diverging branches/i.test(said)) return; // a commit was made meanwhile: next time
    if (!/would be overwritten/i.test(said)) throw err;
    throw new Error('you and someone else changed the same note. Commit your change, then run "git pull"');
  }
}

// ---------------------------------------------------------------------------
// Test-only reset — clear module state between unit tests
// ---------------------------------------------------------------------------

/** @internal Reset cache/status/queue. Used by unit tests only. */
export function __resetGitSyncStateForTests(): void {
  knownRepos.clear();
  statusByRoot.clear();
  unpushedIn.clear();
  fetchByRoot.clear();
  lastRoot = null;
  gitQueue = Promise.resolve();
}
