/** One line for people who have never written a note: where to start. */
import { sfxKnowsNotes } from '../../lib/storage.js';

let _hint: HTMLElement | null = null;
let _unwatch: (() => void) | null = null;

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
  text.textContent = 'Click + to write a note, or 🎯 to pick an element.';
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
