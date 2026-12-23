/** The extension ID follows from one public key. A second value anywhere breaks installs or pairing. */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  deriveExtensionId,
  MANIFEST_PUBLIC_KEY,
  RETIRED_EXTENSION_ID,
  STABLE_EXTENSION_ID,
} from '../src/extension-id.js';

// `npm test` runs in the repo root.
const read = (path: string) => readFileSync(path, 'utf8');

describe('extension ID', () => {
  test('.keys holds the same public key and the ID that follows from it', () => {
    assert.equal(read('.keys/manifest-key.txt').trim(), MANIFEST_PUBLIC_KEY);
    assert.equal(read('.keys/extension-id.txt').trim(), deriveExtensionId(MANIFEST_PUBLIC_KEY));
    assert.match(STABLE_EXTENSION_ID, /^[a-p]{32}$/);
    assert.notEqual(STABLE_EXTENSION_ID, RETIRED_EXTENSION_ID);
  });

  test('no other source file spells out an ID or a key', () => {
    const allowed: Record<string, string[]> = {
      '.keys/extension-id.txt': [STABLE_EXTENSION_ID],
      '.keys/manifest-key.txt': [MANIFEST_PUBLIC_KEY],
      'host/src/extension-id.ts': [MANIFEST_PUBLIC_KEY, RETIRED_EXTENSION_ID],
      'installer/stikfix.iss': [RETIRED_EXTENSION_ID],
    };
    const files = execFileSync('git', ['ls-files', '--', '.keys', 'bin', 'entrypoints', 'host', 'installer', 'lib', 'scripts', 'wxt.config.ts'], { encoding: 'utf8' })
      .split('\n')
      .filter((file) => /\.(ts|mjs|iss|txt|html)$/.test(file));
    assert.ok(files.length > 20);
    // Made-up IDs that tests use.
    const madeUp = ['abcdefghijklmnopabcdefghijklmnop', 'ponmlkjihgfedcbaponmlkjihgfedcba'];
    for (const file of files) {
      const found = read(file).match(/\b[a-p]{32}\b|MIIBIjANBgkqhkiG[A-Za-z0-9+/=]+/g) ?? [];
      assert.deepEqual([...new Set(found)].filter((id) => !madeUp.includes(id)).sort(), [...(allowed[file] ?? [])].sort(), file);
    }
  });
});
