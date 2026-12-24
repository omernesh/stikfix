import { takeDraft, type Draft, type DraftArea, type DraftTabs } from '../../lib/drafts.js';
import { SFX_DRAFT_TABS } from '../../lib/types.js';

const nowhere: DraftArea = { get: async () => ({}), set: async () => {}, remove: async () => {} };

/** Where drafts are kept. Nothing from a private window is written to the disk. */
export function draftArea(): DraftArea {
  if (chrome.extension?.inIncognitoContext) return nowhere;
  // Gone once the extension was updated under the page.
  return (chrome.storage?.local as DraftArea | undefined) ?? nowhere;
}

/** The unsent text to go on with at this place, if there is one. */
export async function loadDraft(place: string): Promise<Draft | null> {
  let tabs: DraftTabs = { busy: [] };
  try {
    tabs = ((await chrome.runtime.sendMessage({ type: SFX_DRAFT_TABS })) as DraftTabs | undefined) ?? tabs;
  } catch {
    // Without an answer, rather show a text twice than not at all.
  }
  return takeDraft(draftArea(), place, tabs);
}
