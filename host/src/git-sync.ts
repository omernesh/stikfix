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
 * Node builtins only — no WXT, no Chrome imports.
 */

import { execFile } from 'node:child_process';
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
  options: { cwd: string },
) => Promise<{ stdout: string; stderr: string }>;

export interface GitSyncStatus {
  ok: boolean;
  error?: string;
  at: number;
}

const execFileP = promisify(execFile);

/**
 * Run git unattended: never wait for a password on a terminal nobody sees, never
 * hang the queue forever, and keep messages in English so they can be recognized.
 */
const execFileAsync: ExecFileFn = (file, args, { cwd }) =>
  execFileP(file, [...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });

// ---------------------------------------------------------------------------
// Module-level state
// ---------------------------------------------------------------------------

/** Per-root cache of "is this a git work tree" — repo status is stable per session. */
const gitRepoCache = new Map<string, boolean>();

/** Result of the most recent git-sync attempt per root — one host can serve several folders. */
const statusByRoot = new Map<string, GitSyncStatus>();
/** Root of the most recent attempt, for callers that do not ask about a specific one. */
let lastRoot: string | null = null;

function record(root: string, status: Omit<GitSyncStatus, 'at'>): void {
  statusByRoot.set(root, { ...status, at: Date.now() });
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
 * prints "true". Cached per-root (repo status doesn't change during a session)
 * so /status calls are cheap.
 */
export async function isGitRepo(
  root: string,
  execFileFn: ExecFileFn = execFileAsync,
): Promise<boolean> {
  const cached = gitRepoCache.get(root);
  if (cached !== undefined) return cached;

  let result = false;
  try {
    const { stdout } = await execFileFn('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root });
    result = stdout.trim() === 'true';
  } catch {
    result = false;
  }

  gitRepoCache.set(root, result);
  return result;
}

// ---------------------------------------------------------------------------
// getLastGitSyncStatus — read the most recent attempt (for /status)
// ---------------------------------------------------------------------------

export function getLastGitSyncStatus(root: string | null = lastRoot): GitSyncStatus | null {
  return (root !== null && statusByRoot.get(root)) || null;
}

// ---------------------------------------------------------------------------
// Pushing when another computer pushed first
// ---------------------------------------------------------------------------

/** Did the remote refuse the push because it has commits we do not? */
function isRejectedPush(err: unknown): boolean {
  const text = String((err as { stderr?: string }).stderr ?? '').toLowerCase();
  return text.includes('fetch first') || text.includes('non-fast-forward');
}

/**
 * Publish the local note commits on top of the remote branch WITHOUT touching the
 * owner's branch, index or working tree: the merge happens in git's object store
 * (merge-tree) and only the result is pushed. The owner may be mid-edit, so a
 * pull or rebase here is not an option. The next ordinary `git pull` reconciles
 * the local branch, since both sides then hold the same note files.
 *
 * Refuses when unpushed local commits change anything besides notes — publishing
 * the owner's own work in rewritten form is not ours to do.
 */
async function pushOntoRemote(root: string, notesDir: string, run: ExecFileFn): Promise<void> {
  const git = async (...args: string[]) => (await run('git', args, { cwd: root })).stdout.trim();

  const head = await git('symbolic-ref', 'HEAD');
  const upstream = await git('for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', head);
  const [remote, remoteRef] = upstream.split(' ');
  if (!remote || !remoteRef) throw new Error('the current branch has no upstream');

  await git('fetch', remote);
  const outside = await git('diff', '--name-only', '@{u}...HEAD', '--', ':/', `:(exclude)${notesDir}`);
  if (outside) {
    throw new Error('the remote has new commits and you have unpushed commits of your own. Run git pull, then git push');
  }

  let tree: string;
  try {
    tree = (await git('merge-tree', '--write-tree', '@{u}', 'HEAD')).split('\n')[0];
  } catch {
    throw new Error('the remote has new commits that could not be combined automatically. Run git pull, then git push');
  }
  const commit = await git('commit-tree', tree, '-p', '@{u}', '-m', 'stikfix: sync notes');
  await git('push', remote, `${commit}:${remoteRef}`);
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
 *  4. `git push` — uses the current branch's upstream. If another computer pushed
 *     first, publish the notes on top of its commits (see pushOntoRemote). Any
 *     other failure is recorded; the commit is already local and safe.
 *  5. Full success → record {ok:true}.
 *
 * Serialized through a module-level queue; catches ALL errors internally so it can
 * be fired non-awaited without ever crashing the host.
 */
export function gitSyncNote(args: {
  root: string;
  notesDir: string;
  serial: number;
  execFileFn?: ExecFileFn;
}): Promise<void> {
  const { root, notesDir, serial } = args;
  const run = args.execFileFn ?? execFileAsync;

  // Chain onto the queue; the wrapped body never rejects.
  const next = gitQueue.then(async () => {
    try {
      if (!(await isGitRepo(root, run))) {
        record(root, { ok: false, error: 'not a git repository' });
        return;
      }

      // Stage only the notes dir (absolute path is fine with cwd=root).
      await run('git', ['add', '--', notesDir], { cwd: root });

      // Pathspec-limited commit — fixed message, NNNN = zero-padded serial digits.
      const message = `stikfix: note ${String(serial).padStart(4, '0')}`;
      try {
        await run('git', ['commit', '-m', message, '--', notesDir], { cwd: root });
      } catch (commitErr) {
        if (isNothingToCommit(commitErr)) {
          // Note path already committed — treat as success/no-op.
          record(root, { ok: true });
          return;
        }
        throw commitErr;
      }

      try {
        await run('git', ['push'], { cwd: root });
      } catch (pushErr) {
        if (!isRejectedPush(pushErr)) throw pushErr;
        await pushOntoRemote(root, notesDir, run);
      }

      record(root, { ok: true });
    } catch (err) {
      const e = err as { message?: string; stderr?: string };
      const detail = (e.stderr && e.stderr.trim()) || e.message || String(err);
      record(root, { ok: false, error: detail });
    }
  });

  // Keep the queue alive even if something unexpected escapes (it shouldn't).
  gitQueue = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// Test-only reset — clear module state between unit tests
// ---------------------------------------------------------------------------

/** @internal Reset cache/status/queue. Used by unit tests only. */
export function __resetGitSyncStateForTests(): void {
  gitRepoCache.clear();
  statusByRoot.clear();
  lastRoot = null;
  gitQueue = Promise.resolve();
}
