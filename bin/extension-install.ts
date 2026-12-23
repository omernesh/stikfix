/**
 * Puts the browser extension from the npm package into a folder people can find and that
 * stays put. npx runs from a cache folder that is hard to find and can be cleared, and the
 * browser needs the folder for as long as the extension is loaded.
 *
 * Side-effect-free on import, like skill-install.ts.
 */

import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MANIFEST_PUBLIC_KEY } from '../host/src/extension-id.js';

/** Not a hidden folder: the browser's folder dialog doesn't show those on macOS and Linux. */
export function extensionDir(homeDir: string): string {
  return join(homeDir, 'stikfix-extension');
}

/** Only a folder that holds our extension, or nothing at all, may be replaced or removed. */
function isOurs(dir: string): boolean {
  if (readdirSync(dir).length === 0) return true;
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { key?: string };
    return manifest.key === MANIFEST_PUBLIC_KEY;
  } catch {
    return false;
  }
}

/**
 * Copy the built extension to its folder, replacing an older copy. A loaded extension sees
 * the new version there and reloads itself (lib/update-monitor.ts). Never throws.
 */
export function installExtension(
  homeDir: string,
  builtDir: string,
): { ok: true; path: string } | { ok: false; path: string; error: string } {
  const path = extensionDir(homeDir);
  try {
    if (!existsSync(join(builtDir, 'manifest.json'))) {
      return { ok: false, path, error: `there is no built extension in ${builtDir}` };
    }
    if (existsSync(path) && !isOurs(path)) {
      return { ok: false, path, error: 'the folder holds something else; move it and run init again' };
    }
    // The folder always holds a manifest of ours, so that a copy that stopped halfway can be
    // repeated. In an existing folder the new one goes last: its version is what makes a
    // loaded extension reload.
    const from = join(builtDir, 'manifest.json');
    const to = join(path, 'manifest.json');
    if (!existsSync(to)) cpSync(from, to);
    cpSync(builtDir, path, { recursive: true, filter: (file) => file !== from });
    cpSync(from, to);
    removeLeftovers(path, builtDir);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, path, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Files of an older version; built file names change. They do no harm if they stay. */
function removeLeftovers(path: string, builtDir: string): void {
  try {
    for (const name of readdirSync(path, { recursive: true }) as string[]) {
      if (!existsSync(join(builtDir, name))) rmSync(join(path, name), { recursive: true, force: true });
    }
  } catch {
    /* the next init tries again */
  }
}

/** Remove the extension folder, if it is ours. Never throws. */
export function removeExtension(homeDir: string): { removed: boolean; path: string } {
  const path = extensionDir(homeDir);
  try {
    if (existsSync(path) && isOurs(path)) {
      // The manifest goes last, so that a removal that stopped halfway can be repeated.
      for (const name of readdirSync(path)) {
        if (name !== 'manifest.json') rmSync(join(path, name), { recursive: true, force: true });
      }
      rmSync(path, { recursive: true, force: true });
      return { removed: true, path };
    }
  } catch {
    /* best-effort */
  }
  return { removed: false, path };
}
