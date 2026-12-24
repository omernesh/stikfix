/** Entry of dist/host/stikfix-host.cjs, the one-file host that `npx stikfix init` installs. */
import { startHttpHost } from './index.js';

startHttpHost().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
