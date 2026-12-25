import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendToasts } from '../send-toasts.js';

/** Just enough of a page: a list of messages, found by class or by `data-send`. */
function page() {
  type Toast = { text: string; isError: boolean; dataset: { send?: string }; remove: () => void };
  let toasts: Toast[] = [];
  const root = {
    querySelectorAll: (selector: string) => {
      const kind = /^\[data-send="(\w+)"\]$/.exec(selector)?.[1];
      return toasts.filter((t) => (kind ? t.dataset.send === kind : t.isError));
    },
  } as unknown as ParentNode;
  const show = (text: string, isError: boolean) => {
    const toast: Toast = { text, isError, dataset: {}, remove: () => { toasts = toasts.filter((t) => t !== toast); } };
    toasts.push(toast);
  };
  return { show, send: () => sendToasts(show, root), texts: () => toasts.map((t) => t.text) };
}

test('git sync works again: the old warning is gone before "Saved" shows', () => {
  const p = page();
  p.send().saved('Saved, but git sync is failing', true);
  p.send().saved('Saved as note 0002', false);
  assert.deepEqual(p.texts(), ['Saved as note 0002']);
});

test('git sync keeps failing: ten notes leave one warning', () => {
  const p = page();
  for (let i = 0; i < 10; i++) p.send().saved('Saved, but git sync is failing', true);
  assert.deepEqual(p.texts(), ['Saved, but git sync is failing']);
});

test('a failed note does not take the warning away, and the next try clears only the failure', () => {
  const p = page();
  p.send().saved('Saved, but git sync is failing', true);
  p.send().failed('The host is not running', true);
  assert.deepEqual(p.texts(), ['Saved, but git sync is failing', 'The host is not running']);
  p.send();
  assert.deepEqual(p.texts(), ['Saved, but git sync is failing']);
});

test('an error that is not about sending stays', () => {
  const p = page();
  p.show('1 note could not be read', true);
  p.send().failed('The host is not running', true);
  p.send().saved('Saved as note 0001', false);
  assert.deepEqual(p.texts(), ['1 note could not be read', 'Saved as note 0001']);
});
