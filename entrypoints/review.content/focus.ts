/**
 * Keyboard focus and screen reader messages for the whole review UI.
 *
 * Cards close, lists are drawn again and everything hides for a screenshot. Each time the
 * browser drops the focus, and the next Tab would start at the top of the page. keepFocus()
 * notices that and puts the focus where the user was, or next to it.
 *
 * Only for people who work with the keyboard. With the mouse, the focus goes back to the page
 * when a card closes: otherwise the page's own shortcuts are dead, and Space presses our button.
 */

/** Pins are drawn again only after the notes are loaded. */
const WAIT_MS = 3000;

let cleanup: (() => void) | null = null;
/** Did the user get here with keys? Typing a note, Ctrl+Enter and Esc say nothing about that. */
let byKeyboard = false;

const onPointer = () => {
  byKeyboard = false;
};
const onKey = (e: KeyboardEvent) => {
  const onButton = (e.composedPath()[0] as Element | undefined)?.tagName === 'BUTTON';
  if (e.key === 'Tab' || (onButton && (e.key === 'Enter' || e.key === ' '))) byKeyboard = true;
};

let regions: Record<'polite' | 'assertive', HTMLElement> | null = null;

function usable(el: HTMLElement | null | undefined): boolean {
  return !!el && el.isConnected && el.getClientRects().length > 0 && !(el as HTMLButtonElement).disabled;
}

export function focusOn(el: HTMLElement | null | undefined): boolean {
  if (!el || !usable(el)) return false;
  el.focus({ preventScroll: true });
  return true;
}

/** Move the focus on, but only for someone who works with the keyboard. */
export function focusNext(el: HTMLElement | null | undefined): boolean {
  return byKeyboard && focusOn(el);
}

/** The shortcut for the toolbar. */
export function focusToolbar(container: HTMLElement): void {
  byKeyboard = true;
  focusOn(container.querySelector<HTMLElement>('.sfx-picker-btn'));
}

/** Remember the parts by what they are, because the element itself may be gone later. */
interface Place {
  el: HTMLElement;
  card: HTMLElement | null;
  part: 'pin' | 'row' | 'panel' | 'toolbar' | 'other';
  serial?: string;
  /** It was hidden or switched off while it had the focus. Otherwise the user left it. */
  lost?: boolean;
}

function placeOf(el: HTMLElement): Place {
  const card = el.closest<HTMLElement>('#sfx-card');
  const part = el.closest('.sfx-pin') ? 'pin'
    : el.closest('.sfx-panel-row') ? 'row'
    : el.closest('.sfx-panel') ? 'panel'
    : el.closest('#sfx-chip') ? 'toolbar'
    : 'other';
  return { el, card, part, serial: el.closest<HTMLElement>('[data-serial]')?.dataset.serial };
}

export function keepFocus(container: HTMLElement): void {
  stopKeepingFocus();
  const root = container.getRootNode() as ShadowRoot;
  const find = (selector: string) => container.querySelector<HTMLElement>(selector);
  let last: Place | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const forget = () => {
    last = null;
    clearTimeout(timer);
    timer = undefined;
  };

  /** Where to go when `place` is gone for good. */
  const fallback = (place: Place): boolean => {
    const pin = place.serial === undefined ? null : find(`.sfx-pin[data-serial="${CSS.escape(place.serial)}"]`);
    if (place.card) {
      if (focusOn(find('#sfx-card'))) return true;
      if (place.card.classList.contains('sfx-card-pin')) return focusOn(pin) || focusOn(find('.sfx-panel-btn'));
      if (place.card.classList.contains('sfx-card-element')) return focusOn(find('.sfx-picker-btn'));
    }
    if (place.part === 'row' || place.part === 'panel') return focusOn(find('.sfx-panel')) || focusOn(find('.sfx-panel-btn'));
    if (place.part === 'toolbar') return focusOn(find('.sfx-label-routed')) || focusOn(find('.sfx-picker-btn'));
    return focusOn(find('#sfx-fab'));
  };

  const check = () => {
    if (!last || root.activeElement) return;
    const place = last;
    // The user has gone somewhere else on the page.
    if (document.activeElement && document.activeElement !== document.body) return forget();
    if (usable(place.el)) return void (place.lost && place.el.focus({ preventScroll: true }));
    place.lost = true;
    // Hidden or switched off for a moment, for a screenshot or while sending.
    if (place.el.isConnected) return;
    if (!byKeyboard) return forget();
    if (place.serial !== undefined && !place.card) {
      const kind = place.part === 'pin' ? '.sfx-pin' : '.sfx-panel-row';
      if (focusOn(find(`${kind}[data-serial="${CSS.escape(place.serial)}"]`))) return;
      if (place.part === 'pin') {
        timer ??= setTimeout(() => {
          if (last === place && !root.activeElement) fallback(place);
        }, WAIT_MS);
        return;
      }
    }
    if (!fallback(place)) focusOn(find('#sfx-fab'));
  };

  const onFocusIn = (e: FocusEvent) => {
    forget();
    last = placeOf(e.target as HTMLElement);
  };
  const onFocusOut = () => {
    const place = last;
    // The element is still in its place when the browser reports this, so look a moment later.
    setTimeout(() => {
      if (last === place && place && !root.activeElement && usable(place.el)) forget(); // the user clicked elsewhere
    });
  };
  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  container.addEventListener('focusin', onFocusIn);
  container.addEventListener('focusout', onFocusOut);
  const observer = new MutationObserver(check);
  observer.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'disabled', 'hidden'] });

  regions = { polite: document.createElement('div'), assertive: document.createElement('div') };
  for (const [how, region] of Object.entries(regions)) {
    region.className = 'sfx-live';
    region.setAttribute('aria-live', how);
    container.appendChild(region);
  }

  cleanup = () => {
    forget();
    observer.disconnect();
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    container.removeEventListener('focusin', onFocusIn);
    container.removeEventListener('focusout', onFocusOut);
    for (const region of Object.values(regions ?? {})) region.remove();
    regions = null;
  };
}

export function stopKeepingFocus(): void {
  cleanup?.();
  cleanup = null;
}

/**
 * Let a screen reader say it. The regions exist from the start: one that is added together
 * with its text is often not read.
 */
export function say(text: string, urgent = false): void {
  const region = regions?.[urgent ? 'assertive' : 'polite'];
  if (!region) return;
  region.textContent = '';
  setTimeout(() => {
    region.textContent = text;
  }, 50);
}
