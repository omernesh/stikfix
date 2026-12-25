import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTestNote } from '../test-notes.js';

test('only notes exactly like the old toolbar button wrote are test notes', () => {
  const note = { mode: 'free', text: 'stikfix relay proof', screenshots: [] as string[] };
  assert.equal(isTestNote(note), true);
  assert.equal(isTestNote({ ...note, text: 'stikfix relay proof?' }), false);
  assert.equal(isTestNote({ ...note, text: 'Remove "stikfix relay proof"' }), false);
  assert.equal(isTestNote({ ...note, text: 'Stikfix relay proof' }), false);
  assert.equal(isTestNote({ ...note, mode: 'element' }), false);
  assert.equal(isTestNote({ ...note, screenshots: ['0001+1.png'] }), false);
});
