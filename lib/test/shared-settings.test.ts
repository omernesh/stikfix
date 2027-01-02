import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setSwitch, syncShared, type LocalSettings, type SettingsIo } from '../shared-settings.js';
import { canonicalPath } from '../host-match.js';
import { rememberFolder, syncSettings, type SettingsRequest } from '../../host/src/shared-settings.js';

const SITE = 'http://localhost:3000';

/** A browser with its own storage, talking to the real host code over a shared file. */
function browser(file: string, had: Partial<LocalSettings> = {}) {
  let stored: LocalSettings = {
    originMap: {}, gitSync: {}, fetchNotes: {}, joined: false, pending: { gitSync: {}, fetchNotes: {} }, ...had,
  };
  const state = { online: true };
  const io: SettingsIo = {
    read: async () => structuredClone(stored),
    write: async (s) => void (stored = structuredClone(s)),
    send: async (message) =>
      state.online ? { type: 'SETTINGS', ...(await syncSettings(message as SettingsRequest, file)) } : undefined,
  };
  return { io, state, get: () => stored };
}

async function withFolders(run: (file: string, a: string, b: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'sfx-shared-'));
  try {
    await mkdir(join(dir, 'a'));
    await mkdir(join(dir, 'b'));
    await run(join(dir, 'config', 'shared-settings.json'), join(dir, 'a'), join(dir, 'b'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('settings shared between browsers', () => {
  it('a second browser gets the folders and switches of the first', () =>
    withFolders(async (file, a) => {
      const key = canonicalPath(a);
      const first = browser(file, { originMap: { [SITE]: a }, gitSync: { [key]: true } });
      await syncShared(first.io);
      const second = browser(file);
      await syncShared(second.io);
      assert.equal(second.get().originMap[SITE], a);
      assert.equal(second.get().gitSync[key], true);
      assert.equal(first.get().gitSync[key], true);
    }));

  it('a folder picked later reaches a browser that has none for the site', () =>
    withFolders(async (file, a) => {
      const second = browser(file);
      await syncShared(second.io);
      await rememberFolder(SITE, a, file);
      await syncShared(second.io);
      assert.equal(second.get().originMap[SITE], a);
    }));

  it('a browser keeps its own folder for a site', () =>
    withFolders(async (file, a, b) => {
      await syncShared(browser(file, { originMap: { [SITE]: a } }).io);
      const second = browser(file, { originMap: { [SITE]: b } });
      await syncShared(second.io);
      assert.equal(second.get().originMap[SITE], b);
    }));

  it('a switch is off after joining unless every browser with that folder had it on', () =>
    withFolders(async (file, a) => {
      const key = canonicalPath(a);
      const first = browser(file, { originMap: { [SITE]: a }, gitSync: { [key]: true } });
      await syncShared(first.io);
      await syncShared(browser(file, { originMap: { [SITE]: a } }).io);
      await syncShared(first.io);
      assert.equal(first.get().gitSync[key], false);
    }));

  it('turning a switch off reaches the others, also after the host could not be reached', () =>
    withFolders(async (file, a) => {
      const key = canonicalPath(a);
      const first = browser(file, { originMap: { [SITE]: a }, gitSync: { [key]: true } });
      const second = browser(file);
      await syncShared(first.io);
      await syncShared(second.io);

      second.state.online = false;
      await setSwitch(second.io, 'gitSync', a, false);
      assert.equal(second.get().gitSync[key], false);
      second.state.online = true;
      await syncShared(second.io);
      await syncShared(first.io);
      assert.equal(first.get().gitSync[key], false);
      assert.equal(second.get().gitSync[key], false);
    }));

  it('without a host that can share, a browser keeps what it has', async () => {
    const alone = browser('unused', { originMap: { [SITE]: '/somewhere' } });
    alone.state.online = false;
    await syncShared(alone.io);
    assert.deepEqual(alone.get().originMap, { [SITE]: '/somewhere' });
    assert.equal(alone.get().joined, false);
  });

  it('takes no folder that cannot be a note folder, and nothing that is not a site or a switch', () =>
    withFolders(async (file, a) => {
      const shared = await syncSettings(
        { join: { origins: { [SITE]: join(a, 'gone'), 'chrome://x': a }, gitSync: { relative: true, [a]: 'yes' } } },
        file,
      );
      assert.deepEqual(shared, { origins: {}, gitSync: {}, fetchNotes: {} });
    }));
});
