// Loaded before the host tests: they get their own home folder, so that they neither see nor
// change the stikfix of the person who runs them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.STIKFIX_TEST_HOME) {
  const home = mkdtempSync(join(tmpdir(), 'sfx-home-'));
  Object.assign(process.env, { STIKFIX_TEST_HOME: home, HOME: home, USERPROFILE: home });
  process.on('exit', () => {
    try {
      rmSync(home, { recursive: true, force: true });
    } catch {
      // still in use; it is in the temp folder
    }
  });
}
