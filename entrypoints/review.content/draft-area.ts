import type { DraftArea } from '../../lib/drafts.js';

const nowhere: DraftArea = { get: async () => ({}), set: async () => {}, remove: async () => {} };

/** Where drafts are kept. Nothing from a private window is written to the disk. */
export function draftArea(): DraftArea {
  if (chrome.extension?.inIncognitoContext) return nowhere;
  // Gone once the extension was updated under the page.
  return (chrome.storage?.local as DraftArea | undefined) ?? nowhere;
}
