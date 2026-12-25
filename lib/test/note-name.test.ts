import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteName } from '../note-name.js';

test('a note is named by number, status, text and answer', () => {
  const note = { serial: '0002', status: 'flagged', text: 'make it\n  blue' };
  assert.equal(noteName(note), 'Note 0002, flagged: make it blue');
  assert.equal(noteName({ ...note, reply: 'Which blue?' }), 'Note 0002, flagged: make it blue. Answer: Which blue?');
  assert.equal(noteName({ ...note, text: ' ' }), 'Note 0002, flagged: empty');
  assert.ok(noteName({ ...note, text: 'x'.repeat(500) }).length < 150);
});
