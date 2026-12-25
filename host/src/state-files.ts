/**
 * The host's own small files for a project: port, token, and which notes were sent.
 *
 * They belong to one computer, so they are in stikfix's own folder in the user's home. Up to
 * 1.10.1 they were in the project folder. A project in OneDrive then could not start while
 * OneDrive was not running, and two computers that share a folder overwrote each other's files.
 * Those old files are still read when there is no new one yet. They are not deleted: another
 * computer that shares the folder may still have an older version.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

export type StateFile = 'port' | 'token' | 'sent';

/** ~/.local/share/stikfix/projects on Windows, ~/.config/stikfix/projects elsewhere. */
export function stateHome(home: string = homedir(), plat: NodeJS.Platform = process.platform): string {
  return plat === 'win32' ? join(home, '.local', 'share', 'stikfix', 'projects') : join(home, '.config', 'stikfix', 'projects');
}

export function stateDir(root: string, home?: string, plat: NodeJS.Platform = process.platform): string {
  let path = resolve(root);
  if (plat === 'win32') {
    path = path.toLowerCase();
  } else {
    try {
      path = realpathSync.native(path);
    } catch {
      // not there yet
    }
  }
  const name = basename(path).replace(/[^\w.-]/g, '_').slice(0, 40);
  return join(stateHome(home, plat), `${name}-${createHash('sha256').update(path).digest('hex').slice(0, 12)}`);
}

export function statePath(root: string, file: StateFile, home?: string, plat?: NodeJS.Platform): string {
  return join(stateDir(root, home, plat), file);
}

const oldPath = (root: string, file: StateFile) => join(root, `.stikfix-${file}`);

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return ''; // not there, or a cloud drive that is not running
  }
}

/** The content, or an empty string. */
export function readState(root: string, file: StateFile, home?: string): string {
  return read(statePath(root, file, home)) || read(oldPath(root, file));
}

/** The ports on which a host for this folder may answer: ours, and that of a host up to 1.10.1. */
export function knownPorts(root: string, home?: string): number[] {
  const ports = [read(statePath(root, 'port', home)), read(oldPath(root, 'port'))].map(Number);
  return [...new Set(ports)].filter((port) => Number.isInteger(port) && port > 0 && port <= 65535);
}

/** The token is a credential: folder and file are for the owner only, and never an older, more open file. */
export function writeState(root: string, file: StateFile, text: string): void {
  const path = statePath(root, file);
  mkdirSync(stateDir(root), { recursive: true, mode: 0o700 });
  rmSync(path, { force: true });
  writeFileSync(path, text, { encoding: 'utf8', mode: 0o600 });
}
