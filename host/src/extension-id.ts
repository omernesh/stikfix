/**
 * deriveExtensionId — deterministic Chrome extension ID derivation from a
 * base64-encoded SPKI/DER public key (the same value used in manifest.json `key`).
 *
 * Algorithm (Phase 9 / RESEARCH Pattern 3):
 *   1. Base64-decode the manifest `key` field to get DER bytes.
 *   2. SHA-256 hash the DER bytes.
 *   3. Take the first 16 bytes (= first 32 hex nibbles).
 *   4. Map each nibble 0-f to the letter a-p  (0→a, 1→b, … 9→j, a→k, … f→p).
 *
 * This matches how Chrome computes the extension ID from the key field.
 * [VERIFIED: developer.chrome.com/docs/extensions/reference/manifest/key]
 *
 * Node builtins only — no WXT, no Chrome imports.
 */

import { createHash } from 'node:crypto';

/**
 * Public half of the key that signs the .crx, base64 SPKI/DER. The private key is kept
 * outside the repo. wxt.config.ts and the scripts read the same value from
 * .keys/manifest-key.txt; host/test/extension-id.test.ts checks that they agree.
 */
export const MANIFEST_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAyeqyddGYOI57LOXsQmlH0ri2zr4IUeekH8xCPDpzmsRANCd5Hd17JMdW3uBD0ZEAnWViPaYDhMmopoi1TRulpBip4c7K9GdGT31sJjPkWNL3hJJmdphNX3UZ4yYIR9YYw55epRVy5TSsBIzWpcyz4p3+P5izkk/4rEt4BTYNJqt5M1D0ll2vaq7Rhjkq/Hs2GBM4DuwTWV5s9HTqSQYKGDDm+1R2B/7P25H1WamBOdDyVA4pTH/w8cThjWrVa8X3LbmTICCOQXsn6q/Uoik7oIGrK1ToNWl8HfNtYsQzI5CNYYhJ/C8+WL1asehnM3xozs0LhhyVmIBla0rbjVL+8wIDAQAB';

/** ID of the Chrome/Edge/Brave extension; it follows from the public key. */
export const STABLE_EXTENSION_ID = deriveExtensionId(MANIFEST_PUBLIC_KEY);

/**
 * The ID up to 1.7.1, whose signing key was lost. Browsers treat it as a different
 * extension, so the installer removes it and the doctor looks for leftovers.
 */
export const RETIRED_EXTENSION_ID = 'ccdfmbhdcafhmnnnfjpbhgebfkfgjgca';

/**
 * Derive the Chrome extension ID from a base64-encoded SPKI/DER public key.
 *
 * @param publicKeyBase64 - Base64-encoded DER/SPKI public key (the manifest `key` value).
 * @returns 32-character lowercase extension ID using the a-p alphabet.
 *
 * @example
 * const id = deriveExtensionId(MANIFEST_PUBLIC_KEY);
 * // → STABLE_EXTENSION_ID
 */
export function deriveExtensionId(publicKeyBase64: string): string {
  const derBytes = Buffer.from(publicKeyBase64, 'base64');
  const hash = createHash('sha256').update(derBytes).digest('hex');
  // Take first 32 hex nibbles (16 bytes) and map 0-f → a-p
  return hash
    .slice(0, 32)
    .split('')
    .map((c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16)))
    .join('');
}
