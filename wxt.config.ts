import { readFileSync } from 'node:fs';
import { defineConfig } from 'wxt';

// Firefox add-on identity (FUT-01 → shipped). Must match the native-messaging
// manifest's `allowed_extensions` entry (host/src/bootstrap/register.ts) and the
// gecko id the bootstrapper registers (bin/stikfix.ts --browser firefox).
const GECKO_ID = 'stikfix@stikfix.com';

const PUBLIC_KEY = readFileSync(new URL('./.keys/manifest-key.txt', import.meta.url), 'utf8').trim();
const UPDATE_URL = 'https://github.com/omernesh/stikfix/releases/latest/download/update.xml';

export default defineConfig({
  // WXT 0.20 defaults the firefox target to MV2. stikfix is MV3-only by spec
  // (Chrome MV3 service worker, scripting/permissions APIs), so pin MV3 for all
  // targets — Firefox 109+ supports MV3 background scripts + browser_specific_settings.
  manifestVersion: 3,
  zip: { artifactTemplate: '{{name}}-{{packageVersion}}-{{browser}}-{{mode}}.zip' },
  manifest: ({ browser, mode }) => ({
    name: 'stikfix',
    description: 'Pin sticky notes on any page — your AI reads them.',
    // No `version` here: WXT takes it from package.json, the single source.
    icons: {
      16: '/icon/16.png',
      32: '/icon/32.png',
      48: '/icon/48.png',
      128: '/icon/128.png',
    },
    // Phase 3 additions — D-04 / EXT-01
    // Phase 9 addition — ONB-02/03: native messaging for auto-pairing (extension-only API)
    permissions: ['activeTab', 'scripting', 'storage', 'tabs', 'nativeMessaging', 'alarms'],
    // Chrome/Edge: the public key pins the extension ID (see host/src/extension-id.ts).
    // Firefox identifies the add-on via browser_specific_settings.gecko.id, so emit
    // each browser its own identity field and never both at once.
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: GECKO_ID,
              strict_min_version: '109.0',
            },
          },
        }
      : mode === 'store'
      ? {} // The Chrome Web Store sets the ID and the updates itself.
      : {
          // Without it the browser never updates an installed copy: the URL in the
          // installer's policy is only used for the first installation.
          update_url: UPDATE_URL,
          key: PUBLIC_KEY,
        }),
    host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'],
    optional_host_permissions: ['<all_urls>'],
    // Note: no static content_scripts — review UI is injected on-demand via
    // chrome.scripting.executeScript (D-04 / EXT-02)
  }),
  hooks: {
    // CR-01: WXT hoists web_accessible_resources[].matches into host_permissions,
    // including the '<all_urls>' pattern from the runtime content-script CSS.
    // PRD §7.1 mandates host_permissions contain ONLY localhost at install time;
    // '<all_urls>' must be requested on demand via optional_host_permissions.
    // Strip it here after WXT's manifest generation so the grant model is correct.
    'build:manifestGenerated'(_wxt, manifest) {
      manifest.host_permissions = (manifest.host_permissions ?? [])
        .filter((p: string) => p !== '<all_urls>');
    },
  },
});
