import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createUpdateMonitor, isNewer, HOST_CHECK_MS, SETTLE_MS, WRITING_POLL_MS, type UpdateDeps } from '../update-monitor.js';

function setup(over: Partial<UpdateDeps> = {}) {
  const log: string[] = [];
  const monitor = createUpdateMonitor({
    currentVersion: () => '1.7.1',
    askBrowser: async () => log.push('ask'),
    versionOnDisk: async () => '1.7.1',
    isWriting: async () => false,
    reload: () => log.push('reload'),
    sleep: async (ms) => void log.push(`sleep ${ms}`),
    now: () => 0,
    ...over,
  });
  return { log, monitor };
}

describe('isNewer', () => {
  test('compares numbers, not text', () => {
    assert.equal(isNewer('1.10.0', '1.9.9'), true);
    assert.equal(isNewer('2.0', '1.9.9'), true);
    assert.equal(isNewer('1.7.1', '1.7.1'), false);
    assert.equal(isNewer('1.7', '1.7.0'), false);
    assert.equal(isNewer('1.6.9', '1.7.1'), false);
  });
  test('an unreadable version is never newer', () => {
    for (const v of [undefined, null, '', 'latest', '9.x']) assert.equal(isNewer(v, '1.0.0'), false);
  });
});

describe('update monitor', () => {
  test('asks the browser and does nothing else when up to date', async () => {
    const { log, monitor } = setup();
    await monitor.check();
    assert.deepEqual(log, ['ask']);
  });

  test('reloads once newer files are on disk and settled', async () => {
    const { log, monitor } = setup({ versionOnDisk: async () => '1.8.0' });
    await monitor.check();
    assert.deepEqual(log, ['ask', `sleep ${SETTLE_MS}`, 'reload']);
  });

  test('a newer host triggers a check at once, but not on every answer', async () => {
    let now = 0;
    const { log, monitor } = setup({ now: () => now });
    await monitor.hostSeen('1.8.0');
    await monitor.hostSeen('1.8.0');
    assert.deepEqual(log, ['ask']);
    now = HOST_CHECK_MS;
    await monitor.hostSeen('1.8.0');
    assert.deepEqual(log, ['ask', 'ask']);
  });

  test('a host of the same, an older or an unknown version changes nothing', async () => {
    const { log, monitor } = setup();
    for (const version of ['1.7.1', '1.7.0', undefined, 'dev']) await monitor.hostSeen(version);
    assert.deepEqual(log, []);
  });

  test('a newer host replaces the extension when its files are newer too', async () => {
    const { log, monitor } = setup({ versionOnDisk: async () => '1.8.0' });
    await monitor.hostSeen('1.8.0');
    assert.ok(log.includes('reload'));
  });

  test('older files on disk never cause a reload', async () => {
    const { log, monitor } = setup({ versionOnDisk: async () => '1.7.0' });
    await monitor.check();
    assert.deepEqual(log, ['ask']);
  });

  test('files that vanish while being replaced do not cause a reload', async () => {
    let reads = 0;
    const { log, monitor } = setup({
      versionOnDisk: async () => {
        if (reads++ > 0) throw new Error('gone');
        return '1.8.0';
      },
    });
    await monitor.check();
    assert.ok(!log.includes('reload'));
  });

  test('a browser that refuses to check does not stop the disk check', async () => {
    const { log, monitor } = setup({
      askBrowser: async () => { throw new Error('not supported'); },
      versionOnDisk: async () => '1.8.0',
    });
    await monitor.check();
    assert.ok(log.includes('reload'));
  });

  test('waits while a note is being written, then reloads once', async () => {
    const answers = [true, true, false];
    const { log, monitor } = setup({ isWriting: async () => answers.shift() ?? false });
    await Promise.all([monitor.apply(), monitor.apply()]);
    assert.deepEqual(log, [`sleep ${WRITING_POLL_MS}`, `sleep ${WRITING_POLL_MS}`, 'reload']);
    assert.ok(WRITING_POLL_MS < 30_000);
  });
});
