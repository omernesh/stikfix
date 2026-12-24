/**
 * Says in one plain sentence why notes do not reach the git remote and what to do.
 * What git itself wrote is kept as `details`, for those who want to read it.
 *
 * No DOM or chrome access, so it runs under node:test.
 */

export interface SyncProblem {
  text: string;
  /** Git's own words. Missing when `text` already says everything. */
  details?: string;
}

/** Git's words (the host asks for English), most specific first. */
const FROM_GIT: Array<[RegExp, string]> = [
  [
    /tell me who you are|auto-detect email|empty ident|no email was given|no name was given/i,
    'Git does not know who you are. Run the two "git config" commands under "Details" in a terminal, with your own name and address.',
  ],
  [
    /authentication failed|could not read (username|password)|terminal prompts disabled|permission denied \(|invalid username or|host key verification failed/i,
    'Git could not sign in to the remote. Run "git push" once in a terminal in your project and sign in there.',
  ],
  [
    /protected branch|GH006|GH013|pre-receive hook declined|not allowed to push|push declined/i,
    'The remote does not accept pushes to this branch. Work on another branch, or turn off "Sync notes to git" for this project.',
  ],
  [
    /repository .*not found|does not appear to be a git repository|returned error: 404/i,
    'Git did not find the remote repository. Check its address with "git remote -v" in your project.',
  ],
  [
    /permission to .* denied|returned error: 403|write access .* not granted/i,
    'Your account may not push to the remote repository. Ask its owner for write access.',
  ],
  [
    /could not resolve|failed to connect|couldn't connect|timed out|connection (refused|reset|closed)|network is unreachable|unable to access/i,
    'Git could not reach the remote. Check your internet connection. Your next note tries again and brings this one along.',
  ],
  [
    /correct access rights/i,
    'Git could not open the remote repository. Check that "git push" works in a terminal in your project.',
  ],
  [
    /\.lock'?: file exists|another git process/i,
    'Another git program is using this project. Your next note tries again. If this stays, close all git programs and delete the file named under "Details".',
  ],
  [
    /failed to sign|signing failed|secret key/i,
    'Git could not sign the commit. Make a commit yourself in a terminal once, so that git can ask for your key.',
  ],
  [
    /dubious ownership/i,
    'Git does not trust this folder, because it belongs to another user. "Details" has the command that allows it.',
  ],
  [
    /during a (merge|cherry-pick|rebase)|unmerged files|unresolved conflict|needs merge/i,
    'A merge is not finished in this project. Finish it, then your next note syncs both.',
  ],
  [
    /ignored by one of your \.gitignore/i,
    'Your .gitignore leaves out the notes folder. Remove that line, or turn off "Sync notes to git" for this project.',
  ],
];

/** The host's own words, which need no details. An empty addition: they already say what to do. */
const FROM_HOST: Array<[prefix: string, addition: string]> = [
  ['this branch has no upstream', ''],
  ['the remote does not have this branch yet', ''],
  ['the same note was changed on another computer too', ''],
  ['git is still busy', ''],
  ['Not synced:', ''],
  ['this branch and the remote share no history', 'Check with "git remote -v" that the remote is the right one'],
  ['no branch is checked out', 'Check one out, then your next note syncs both'],
  ['the branch was switched while the note was being committed', 'Your next note syncs as usual'],
];

const MAX_DETAILS = 2000;

/** An address may carry a password: https://name:password@host/… */
const withoutPasswords = (text: string) =>
  text
    .replace(/(\w+:\/\/)[^\s/]+@/g, '$1***@')
    // …or a token: https://host/a.git?private_token=…
    .replace(/([?&;][\w-]*(?:token|key|passwd|password|secret|signature|sig|auth)=)[^\s&;'"]+/gi, '$1***');

/** GitHub refuses a push with a secret in it and lists the files. Another branch would not help. */
function secretFound(words: string): string | undefined {
  if (!/GITHUB PUSH PROTECTION|push cannot contain secrets/i.test(words)) return undefined;
  const files = [...new Set([...words.matchAll(/^(?:remote:)?\s*path:\s*(.+?)(?::\d+)?\s*$/gm)].map((found) => found[1]))];
  const where = files.length === 0 ? 'your notes' : files.slice(0, 2).join(' and ') + (files.length > 2 ? ` and ${files.length - 2} more` : '');
  return `GitHub found a secret, such as a password or a key, in ${where} and refused the push. Remove it from the file and from the commit, or allow it with the link under "Details".`;
}

export function explainSyncError(raw: string): SyncProblem {
  const words = withoutPasswords(raw).trim();
  const own = FROM_HOST.find(([prefix]) => words.startsWith(prefix));
  if (own) {
    const said = words.replace(/\.$/, '');
    return { text: `${said.charAt(0).toUpperCase()}${said.slice(1)}.${own[1] ? ` ${own[1]}.` : ''}` };
  }
  const text = secretFound(words) ?? FROM_GIT.find(([pattern]) => pattern.test(words))?.[1];
  return {
    text: text ?? 'Git reported a problem that stikfix does not know. "Details" shows what git says.',
    // The end is what matters: a commit hook may print a lot before it fails.
    details: words.length > MAX_DETAILS ? `…${words.slice(-MAX_DETAILS)}` : words,
  };
}
