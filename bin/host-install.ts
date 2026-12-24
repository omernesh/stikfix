/**
 * Puts the host into a folder that stays. npx runs from npm's cache, which can be cleared at
 * any time; the launcher, autostart and the browser need the files for good.
 *
 * Side-effect-free on import, like skill-install.ts.
 */

import { copyFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { launcherDir } from '../host/src/bootstrap/register.js';

export function hostDir(homeDir: string, plat: NodeJS.Platform = process.platform): string {
  return join(launcherDir(plat, homeDir), 'host');
}

/** Copy `files` there and return their new paths, in the same order. Throws if a copy fails. */
export function installHost(homeDir: string, files: string[]): string[] {
  const dir = hostDir(homeDir);
  mkdirSync(dir, { recursive: true });
  return files.map((file) => {
    const target = join(dir, basename(file));
    // Never a half-written file under the final name: the browser may start it at any time.
    const partial = `${target}.new`;
    copyFileSync(file, partial);
    renameSync(partial, target);
    return target;
  });
}

/** Remove the folder. A host that is still running has read its file and keeps working. */
export function removeHost(homeDir: string): void {
  rmSync(hostDir(homeDir), { recursive: true, force: true });
}
