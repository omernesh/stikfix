/**
 * stikfix toast surface — shadow-root UI
 *
 * Shows transient (success) or persistent (error) feedback after a Send.
 * Never silent — every Send result surfaces a toast (REL-01 / FREE-04).
 *
 * Security invariants:
 *  - ALL host-derived strings (resp.file, resp.error) go into textContent only
 *    — NEVER innerHTML (INVARIANT C / T-04-03)
 *  - sfx-* namespace (INVARIANT D)
 *  - Error dismiss uses .onclick = (idempotent, no listener stacking — Shared Pattern 4)
 */

import { say } from './focus.js';

/** The popup shows more. */
const MAX_DETAILS = 600;
const shorten = (text: string) => (text.length > MAX_DETAILS ? `…${text.slice(-MAX_DETAILS)}` : text);

/**
 * Show a toast notification inside the shadow-root container.
 *
 * A screen reader hears the message through say().
 * Success: auto-dismiss after 3 s, longer texts after 8 s.
 * Error: persists until × is clicked.
 *
 * @param container  The shadow-root container from createShadowRootUi onMount
 * @param msg        Message text (cut off at 400 characters; goes into textContent only)
 * @param isError    true → error style + persistent; false → success + auto-dismiss
 * @param details    Longer text behind "Details", for messages that stay
 */
export function showToast(container: HTMLElement, msg: string, isError: boolean, details?: string): void {
  // Build toast via createElement/textContent — INVARIANT C
  const toast = document.createElement('div');
  toast.className = isError ? 'sfx-toast sfx-toast-error' : 'sfx-toast';
  say(msg.slice(0, 400), isError);

  // Stripe — color-coded left border (success #16a34a / error #dc2626 via CSS)
  const stripe = document.createElement('div');
  stripe.className = 'sfx-toast-stripe';
  toast.appendChild(stripe);

  // Body: icon + message
  const body = document.createElement('div');
  body.className = 'sfx-toast-body';

  const iconSpan = document.createElement('span');
  iconSpan.className = 'sfx-toast-icon';
  iconSpan.setAttribute('aria-hidden', 'true');
  iconSpan.textContent = isError ? '✕' : '✓';
  body.appendChild(iconSpan);

  const msgSpan = document.createElement('span');
  msgSpan.className = 'sfx-toast-msg';
  // Truncate + textContent only — T-04-03 (resp.file / resp.error are host-derived)
  msgSpan.textContent = msg.slice(0, 400);
  if (details) {
    const more = document.createElement('details');
    more.className = 'sfx-toast-details';
    const summary = document.createElement('summary');
    summary.textContent = 'Details';
    const text = document.createElement('pre');
    // Scripts of the page can read what stands in our UI, and could open "Details" themselves.
    // So git's words are put there only when the user does it, and taken out again.
    summary.addEventListener('click', (e) => {
      if (e.isTrusted) text.textContent = more.open ? '' : shorten(details);
    });
    more.append(summary, text);
    msgSpan.append(more);
  }
  body.appendChild(msgSpan);

  toast.appendChild(body);

  // Dismiss button — error toasts only; .onclick = (idempotent — Shared Pattern 4)
  if (isError) {
    const dismiss = document.createElement('button');
    dismiss.className = 'sfx-toast-dismiss';
    dismiss.setAttribute('aria-label', 'Dismiss error');
    dismiss.title = 'Close';
    dismiss.textContent = '×';
    // .onclick assignment — not addEventListener — prevents listener stacking
    // on any potential re-wire; also matches D-09 pattern for idempotency
    dismiss.onclick = () => toast.remove();
    toast.appendChild(dismiss);
  }

  container.appendChild(toast);

  // Success auto-dismiss via opacity transition then remove
  if (!isError) {
    setTimeout(() => {
      toast.style.opacity = '0';
      // Remove after CSS transition completes (200ms declared in styles.css)
      setTimeout(() => toast.remove(), 200);
    }, msg.length > 60 ? 8000 : 3000); // long enough to read
  }
}

type ShowToast = (msg: string, isError: boolean, details?: string) => void;

/** For errors of a send: the next send takes them away, and only them. */
export function untilNextSend(show: ShowToast, inOurUi: HTMLElement): ShowToast {
  const root = inOurUi.getRootNode() as ParentNode;
  return (msg, isError, details) => {
    show(msg, isError, details);
    if (isError) [...root.querySelectorAll<HTMLElement>('.sfx-toast-error')].at(-1)!.dataset.untilSend = '';
  };
}

/** A new try: an error of the last one must not still stand there when the note is saved. */
export function clearSendErrors(inOurUi: HTMLElement): void {
  (inOurUi.getRootNode() as ParentNode).querySelectorAll('[data-until-send]').forEach((toast) => toast.remove());
}
