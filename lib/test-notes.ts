/**
 * Up to 1.8.0 the toolbar had a "Send" button left over from development. It saved a note
 * nobody wrote, and agents tried to work on it (#55). The notes panel offers to delete those.
 */
export const TEST_NOTE_TEXT = 'stikfix relay proof';

/** Exactly what that button saved. A note with one more word may be somebody's own. */
export function isTestNote(note: { mode: string; text: string; screenshots: string[] }): boolean {
  return note.mode === 'free' && note.text === TEST_NOTE_TEXT && note.screenshots.length === 0;
}
