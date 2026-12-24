/** lib/connect-help.ts: what the popup says when nothing is connected. */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { connectHelp, startFailedHelp } from '../connect-help.js';

describe('connectHelp', () => {
  test('no host running: offers to start one, and never claims one was found', () => {
    const help = connectHelp({ connected: [] }, 0);
    assert.match(help?.message ?? '', /^The stikfix host is not running\. .*saves your notes/);
    assert.equal(help?.button, 'Start host');
  });

  test('says nothing when a host is paired, or known projects can be clicked', () => {
    assert.equal(connectHelp({ connected: ['shop'] }, 1), null);
    assert.equal(connectHelp({ connected: [] }, 2), null);
  });

  test('a running host that cannot be paired is named, even beside known projects', () => {
    for (const known of [0, 2]) {
      const help = connectHelp({ connected: [], failed: { name: 'shop', error: 'Something new' } }, known);
      assert.equal(help?.message, '"shop" is running, but could not be paired. Something new');
      assert.equal(help?.button, 'Try again');
    }
  });
});

describe('the reason', () => {
  const cases: [string, RegExp][] = [
    ['Specified native messaging host not found.', /not set up for this browser/],
    ['No such native application com.stikfix.host', /not set up for this browser/],
    ['Config not found. Run: npx stikfix init', /not set up for this browser/],
    ['Access to the specified native messaging host is forbidden.', /another version of this extension/],
    ['Native host has exited.', /stopped unexpectedly/],
    ['Error when communicating with the native messaging host.', /stopped unexpectedly/],
  ];
  for (const [error, expected] of cases) {
    test(error, () => {
      const help = startFailedHelp(error);
      assert.match(help.message, expected);
      assert.match(help.command ?? '', /stikfix@latest init/);
      assert.equal(help.detail, error);
    });
  }

  test('an unknown error is shown as it is', () => {
    assert.equal(startFailedHelp('Disk on fire').message, 'Disk on fire');
  });
});
