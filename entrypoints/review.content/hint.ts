/** One line for people who have never written a note: where to start. */
import { sfxKnowsNotes } from '../../lib/storage.js';

let _hint: HTMLElement | null = null;
let _unwatch: (() => void) | null = null;
let _noFolder = false;

const START = 'Click + to write a note, or 🎯 to pick an element.';
/** Notes from another computer or browser are there, but stikfix can't know in which folder. */
const NOTES_ELSEWHERE = 'Already have notes for this site? Click "Choose folder", pick the folder they are in, and they appear here.';

/** Said by the toolbar: this site has no folder yet. True when that is news. */
export function setNoFolder(noFolder: boolean): boolean {
  if (_noFolder === noFolder) return false;
  _noFolder = noFolder;
  const text = _hint?.querySelector('span');
  if (text) text.textContent = hintText();
  return true;
}

function hintText(): string {
  return _noFolder ? `${START} ${NOTES_ELSEWHERE}` : START;
}

/** What the notes list says when it is empty. */
export function noNotesText(): string {
  return _noFolder ? `No folder yet. ${NOTES_ELSEWHERE}` : 'No notes yet.';
}

/** Shown until the first note is saved in this browser, or until it is closed. */
export async function mountHint(container: HTMLElement): Promise<void> {
  removeHint();
  _unwatch = sfxKnowsNotes.watch((known) => {
    if (known) removeHint();
  });
  if (await sfxKnowsNotes.getValue()) return removeHint();
  if (!container.isConnected || !_unwatch) return;

  const hint = document.createElement('div');
  hint.className = 'sfx-first-hint';
  hint.setAttribute('role', 'note');
  const text = document.createElement('span');
  text.textContent = hintText();
  const close = document.createElement('button');
  close.textContent = '×';
  close.title = 'Close';
  close.setAttribute('aria-label', 'Close hint');
  close.onclick = () => {
    removeHint();
    void sfxKnowsNotes.setValue(true);
  };
  hint.append(text, close);
  container.appendChild(hint);
  _hint = hint;
}

export function removeHint(): void {
  _unwatch?.();
  _unwatch = null;
  _hint?.remove();
  _hint = null;
}
