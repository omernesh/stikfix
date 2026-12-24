/**
 * node:test unit tests for lib/error-toast.ts
 *
 * Asserts verbatim D-01a toast strings for every SendOutcome kind.
 * Zero chrome/DOM surface — pure transform, no mocks required.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mapSendOutcome } from '../error-toast.js';

// ---------------------------------------------------------------------------
// channel-dead outcome
// ---------------------------------------------------------------------------

describe('mapSendOutcome — channel-dead', () => {
  test('after an extension update it says how to keep the note', () => {
    const spec = mapSendOutcome({ kind: 'channel-dead', lastErrorMessage: 'Extension context invalidated.' });
    assert.match(spec.message, /Copy your note, reload this page/);
    assert.equal(spec.isError, true);
  });

  test('with lastErrorMessage "boom" -> Extension error: boom', () => {
    const spec = mapSendOutcome({ kind: 'channel-dead', lastErrorMessage: 'boom' });
    assert.strictEqual(spec.message, 'Extension error: boom');
    assert.strictEqual(spec.isError, true);
  });

  test('without lastErrorMessage -> Extension error: no response (verbatim D-01a)', () => {
    const spec = mapSendOutcome({ kind: 'channel-dead' });
    assert.strictEqual(spec.message, 'Extension error: no response');
    assert.strictEqual(spec.isError, true);
  });

  test('with undefined lastErrorMessage -> Extension error: no response', () => {
    const spec = mapSendOutcome({ kind: 'channel-dead', lastErrorMessage: undefined });
    assert.strictEqual(spec.message, 'Extension error: no response');
    assert.strictEqual(spec.isError, true);
  });
});

// ---------------------------------------------------------------------------
// relay-error outcome
// ---------------------------------------------------------------------------

describe('mapSendOutcome — relay-error', () => {
  test('passes error string through unchanged: "unauthorized"', () => {
    const spec = mapSendOutcome({ kind: 'relay-error', error: 'unauthorized' });
    assert.strictEqual(spec.message, 'unauthorized');
    assert.strictEqual(spec.isError, true);
  });

  test('passes long error string verbatim: "Host unreachable: TypeError: fetch failed"', () => {
    const spec = mapSendOutcome({ kind: 'relay-error', error: 'Host unreachable: TypeError: fetch failed' });
    assert.strictEqual(spec.message, 'Host unreachable: TypeError: fetch failed');
    assert.strictEqual(spec.isError, true);
  });
});

// ---------------------------------------------------------------------------
// ok outcome
// ---------------------------------------------------------------------------

describe('mapSendOutcome — ok', () => {
  const saved = (file: string, serial = '0002') => mapSendOutcome({ kind: 'ok', file, serial });

  test('says the number and the project, not a path (#56)', () => {
    assert.deepStrictEqual(saved('/home/me/myapp/notes/0002-20260603-101010.md'), {
      message: 'Saved as note 0002 in myapp.',
      isError: false,
    });
    assert.equal(saved('C:\\code\\my app\\notes\\0002-20260603-101010.md').message, 'Saved as note 0002 in my app.');
  });

  test('a notes folder with another name, and a bare file name', () => {
    assert.equal(saved('/home/me/review/0002-x.md').message, 'Saved as note 0002 in review.');
    assert.equal(saved('0002-x.md').message, 'Saved as note 0002.');
  });

  test('the first note in a folder also says the next step', () => {
    const { message } = saved('/home/me/myapp/notes/0001-x.md', '0001');
    assert.match(message, /^Saved as note 0001 in myapp\. .*read my notes\.$/);
    assert.ok(message.length < 200, 'the toast cuts longer texts');
  });

  test('a failing git sync is shown even though the note was saved', () => {
    const spec = mapSendOutcome({ kind: 'ok', file: 'test.md', serial: '0002', syncError: 'no upstream' });
    assert.strictEqual(spec.isError, true);
    assert.match(spec.message, /saved on this computer.*Details/);
    assert.strictEqual(spec.details, 'no upstream');
  });
});
