/** The extension's own SettingsIo: chrome.storage and the native host. */

import { storage } from 'wxt/utils/storage';
import { setSwitch, syncShared, type SettingsIo, type SwitchName, type Switches } from './shared-settings.js';
import { loadGitSync, sfxOriginMap, sfxPrefs } from './storage.js';

const NATIVE_HOST_NAME = 'com.stikfix.host';
/** A note must not wait on settings for longer than this. */
const TIMEOUT_MS = 3000;

const sfxShared = storage.defineItem<{ joined: boolean; pending: Switches }>('local:sfxShared', {
  fallback: { joined: false, pending: { gitSync: {}, fetchNotes: {} } },
});

const io: SettingsIo = {
  async read() {
    const gitSync = await loadGitSync(); // first: converts the switches of old versions
    const [originMap, prefs, shared] = await Promise.all([
      sfxOriginMap.getValue(),
      sfxPrefs.getValue(),
      sfxShared.getValue(),
    ]);
    return { originMap, gitSync, fetchNotes: prefs.fetchNotes ?? {}, ...shared };
  },
  async write({ originMap, gitSync, fetchNotes, joined, pending }) {
    await sfxPrefs.setValue({ ...(await sfxPrefs.getValue()), gitSync, fetchNotes });
    await sfxOriginMap.setValue(originMap);
    await sfxShared.setValue({ joined, pending });
  },
  send: (message) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), TIMEOUT_MS);
      chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, message, (reply: unknown) => {
        clearTimeout(timer);
        resolve(chrome.runtime.lastError ? undefined : reply);
      });
    }),
};

// One at a time, so that two calls never write over each other.
let queue: Promise<void> = Promise.resolve();
const inTurn = (work: () => Promise<void>) => (queue = queue.then(work).catch(console.error));

/** Take over what other browsers have set. Never throws. */
export const pullSharedSettings = (): Promise<void> => inTurn(() => syncShared(io));

export const changeSwitch = (name: SwitchName, folder: string, on: boolean): Promise<void> =>
  inTurn(() => setSwitch(io, name, folder, on));
