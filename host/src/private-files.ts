/**
 * Keep the host's own files out of the user's git repository.
 *
 * They are no longer in the project folder (see state-files.ts), but older versions, maybe on a
 * teammate's computer, still put them there.
 * `.stikfix-token` is a secret and `.stikfix-port` is per computer. Committed,
 * they hand the token to everyone with the repo, and each `git pull` overwrites
 * them with another computer's values, which breaks pairing.
 *
 * New repos are covered through `.git/info/exclude`: local to this clone, never
 * committed, so no tracked file changes. Files that are ALREADY committed are
 * only reported; removing them from the repo is the owner's decision.
 */

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { runGit, type ExecFileFn } from './git-sync.js';
import { statePath } from './state-files.js';

export const PRIVATE_FILES = ['.stikfix-token', '.stikfix-port', '.stikfix-sent'] as const;

/** Private files git tracks in `root`; empty when none, or when not a git repo. */
export async function committedPrivateFiles(root: string, git: ExecFileFn = runGit): Promise<string[]> {
  try {
    const { stdout } = await git('git', ['ls-files', '--', ...PRIVATE_FILES], { cwd: root });
    return stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** Add the private files to this clone's exclude list. No-op outside a git repo. */
export async function excludePrivateFiles(root: string, git: ExecFileFn = runGit): Promise<void> {
  let excludePath: string;
  try {
    // --git-path resolves linked worktrees and submodules; may be relative to root.
    const { stdout } = await git('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: root });
    excludePath = resolve(root, stdout.trim());
  } catch {
    return; // not a git repo, or git is not installed
  }
  const current = await readFile(excludePath, 'utf8').catch(() => '');
  const lines = current.split(/\r?\n/);
  const missing = PRIVATE_FILES.filter((f) => !lines.includes(f));
  if (missing.length === 0) return;
  await mkdir(dirname(excludePath), { recursive: true });
  const separator = current === '' || current.endsWith('\n') ? '' : '\n';
  await appendFile(excludePath, `${separator}${missing.join('\n')}\n`, 'utf8');
}

/** What the owner should do about committed private files. */
export function committedFilesAdvice(files: readonly string[], root: string): string {
  return (
    `${files.join(' and ')} ${files.length > 1 ? 'are' : 'is'} committed to this project's git repo. ` +
    `Run "git rm --cached ${files.join(' ')}" and commit.` +
    (files.includes('.stikfix-token')
      ? ` Then delete .stikfix-token and ${statePath(root, 'token')} and restart the host: the old token stays readable in git history.`
      : '')
  );
}

let committed: string[] = [];

/** Run once at host start. Never throws: the host must start whatever git says. */
export async function protectPrivateFiles(root: string): Promise<void> {
  try {
    await excludePrivateFiles(root);
    committed = await committedPrivateFiles(root);
    if (committed.length > 0) console.error(`stikfix-host: WARNING: ${committedFilesAdvice(committed, root)}`);
  } catch (e: unknown) {
    console.error(`stikfix-host: could not update .git/info/exclude: ${String(e)}`);
  }
}

/** Warning for GET /status. Asks git again only while there is something to clear. */
export async function privateFilesWarning(root: string): Promise<string | null> {
  if (committed.length > 0) committed = await committedPrivateFiles(root);
  return committed.length > 0 ? committedFilesAdvice(committed, root) : null;
}
