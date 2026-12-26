import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateHelp } from '../update-help.js';

test('names the one way that fits how stikfix was installed', () => {
  assert.match(updateHelp(true).text, /Update Stikfix/);
  assert.equal(updateHelp(true).command, undefined);
  assert.doesNotMatch(updateHelp(false).text, /Update Stikfix/);
  assert.equal(updateHelp(false).command, 'npx --yes stikfix@latest init');
});

test('names both ways when the host is too old to say', () => {
  const help = updateHelp(undefined);
  assert.match(help.text, /Update Stikfix/);
  assert.equal(help.command, 'npx --yes stikfix@latest init');
});
