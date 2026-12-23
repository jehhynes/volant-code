// The page's tooltip, in place of the browser's: one element (#tip) shows the `data-tip` of the control under the mouse, after a moment, at
// once while another tip showed a moment ago, and at once for a control the keyboard focuses. On a touch screen a long press shows it, except
// on a control whose long press is its own action (`data-hold`). Any press, Escape, a scroll, a resize or the window losing focus hides it.

import { tipPlace } from './menuPlace.js';

/** How long the mouse rests on a control before its tip shows. */
export const TIP_DELAY_MS = 500;
/** How long after a tip hides that the next shows at once, so a pass along a toolbar reads each label. */
export const TIP_WARM_MS = 300;
/** How long a finger holds still on a control before its tip shows, and how far it may move. */
export const TIP_HOLD_MS = 500;
const HOLD_SLOP = 10;
/** How long after a long press ends that its click still comes. */
const CLICK_MS = 400;
/** How long a tip shown by a long press stays once the finger lifts. */
export const TIP_LINGER_MS = 1_500;

/**
 * When a popup that follows the pointer's rest shows, as the page's tip and the list's row card do: after `TIP_DELAY_MS`, or at once while one
 * shows or within `TIP_WARM_MS` after one hid, so a pass along a toolbar or down the list reads each in turn.
 */
export function restDelay() {
  let hiddenAt = -Infinity;
  let waiting: ReturnType<typeof setTimeout> | undefined;

  return {
    /** Runs `show` once the pointer has rested, or at once while one shows (`showing`) or one hid a moment ago. */
    wait(showing: boolean, show: () => void): void {
      clearTimeout(waiting);
      if (showing || performance.now() - hiddenAt < TIP_WARM_MS) show();
      else waiting = setTimeout(show, TIP_DELAY_MS);
    },
    /** Drops the wait, if any. */
    cancel(): void {
      clearTimeout(waiting);
    },
    /** A popup hid now, which starts the warm period. */
    hid(): void {
      hiddenAt = performance.now();
    },
  };
}

const words = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();
/** Whether `element`'s text, or a part of it, is cut off. */
const cut = (element: Element): boolean => [element, ...element.querySelectorAll('*')].some((one) => one.scrollWidth > one.clientWidth);

/** The tip `control` shows: its `data-tip`, unless that only repeats its text and none of the text is cut off. */
export function tipOf(control: HTMLElement): string | null {
  const text = control.dataset['tip'] ?? '';

  return text.trim() === '' || (words(text) === words(control.textContent) && !cut(control)) ? null : text;
}

/** Places `tip` for `anchor`: fixed in the viewport, its `above` class set when it shows above. */
export function placeTip(tip: HTMLElement, anchor: Element): void {
  tip.style.left = '0px';
  tip.style.top = '0px';

  const drawn = tip.getBoundingClientRect();
  const place = tipPlace(anchor.getBoundingClientRect(), drawn, { width: document.documentElement.clientWidth, height: window.innerHeight });

  // A transformed parent moves a fixed element with it, so the offset from where 0, 0 drew is taken off.
  tip.style.left = `${place.left - drawn.left}px`;
  tip.style.top = `${place.top - drawn.top}px`;
  tip.classList.toggle('above', place.above);
}

/** Shows the tips of the page's controls in `tip`, until `signal` aborts. */
export function tips(tip: HTMLElement, signal: AbortSignal): void {
  let shown: HTMLElement | null = null;
  // Whether the tip shown came with the keyboard's focus, whose Escape still goes on to a menu or a dialog.
  let focused = false;
  // The control whose tip waits for the mouse to rest, and the one last pressed, which shows none until the mouse moves off it. A control that
  // redraws under a still mouse gives a pointerout and a pointerover, and Windows leaves the mouse where a finger tapped, so neither counts.
  let pending: HTMLElement | null = null;
  let quiet: HTMLElement | null = null;
  const rest = restDelay();
  // A touch's hold, which shows the tip after `TIP_HOLD_MS`.
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let lingering: ReturnType<typeof setTimeout> | undefined;
  let hold: { control: HTMLElement; x: number; y: number; held: boolean } | null = null;
  // The control leaving the page, or its tip changing, while it shows.
  const watch = new MutationObserver(() => {
    if (shown === null) return;
    const text = shown.isConnected ? tipOf(shown) : null;

    if (text === null) {
      hide();
    } else if (text !== tip.textContent) {
      tip.textContent = text;
      placeTip(tip, shown);
    }
  });

  const describe = (control: HTMLElement, on: boolean): void => {
    const ids = (control.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id !== '' && id !== tip.id);
    const next = on ? [...ids, tip.id] : ids;

    if (next.length === 0) control.removeAttribute('aria-describedby');
    else control.setAttribute('aria-describedby', next.join(' '));
  };
  const hide = (): void => {
    rest.cancel();
    clearTimeout(waiting);
    clearTimeout(lingering);
    pending = null;

    if (shown === null) return;
    describe(shown, false);
    shown = null;
    rest.hid();
    tip.hidden = true;
    watch.disconnect();
  };
  const show = (control: HTMLElement, byFocus = false): void => {
    const text = tipOf(control);

    hide();
    if (text === null || !control.isConnected) return;
    shown = control;
    focused = byFocus;
    tip.textContent = text;
    tip.hidden = false;
    placeTip(tip, control);
    describe(control, true);
    watch.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-tip'] });
  };
  const controlOf = (target: EventTarget | null): HTMLElement | null => (target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null);
  const on = <K extends keyof WindowEventMap>(name: K, listener: (event: WindowEventMap[K]) => void, capture = true): void => window.addEventListener(name, listener, { capture, signal });

  on('pointerover', (event) => {
    const control = controlOf(event.target);

    if (event.pointerType === 'touch' || control === null || control === shown || control === pending || control === quiet) return;
    pending = control;
    rest.wait(shown !== null, () => show(control));
  });
  on('pointerout', (event) => {
    const from = controlOf(event.target);

    if (event.pointerType === 'touch' || from === null || (event.relatedTarget instanceof Node && from.contains(event.relatedTarget))) return;
    if (from === pending) {
      rest.cancel();
      pending = null;
    }
    if (from === shown) hide();
  });
  const typesText = (element: Element): boolean =>
    element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable) || (element instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(element.type));
  on('focusin', (event) => {
    const control = controlOf(event.target);
    let keyboard = false;

    try {
      keyboard = event.target instanceof Element && event.target.matches(':focus-visible');
    } catch {
      // A DOM without :focus-visible shows no tip on focus.
    }
    // A text field matches :focus-visible however it was focused, so it shows its tip only on hover, never on focus.
    if (control !== null && keyboard && !typesText(control)) show(control, true);
  });
  on('focusout', (event) => {
    if (shown !== null && event.target instanceof Node && shown.contains(event.target)) hide();
  });
  on('pointerdown', (event) => {
    hide();
    hold = null;

    const control = controlOf(event.target);

    quiet = control;
    if (event.pointerType !== 'touch' || control === null || control.closest('[data-hold]') !== null) return;
    const pressed = { control, x: event.clientX, y: event.clientY, held: false };

    hold = pressed;
    waiting = setTimeout(() => {
      pressed.held = true;
      show(control);
    }, TIP_HOLD_MS);
  });
  on('pointermove', (event) => {
    if (event.pointerType !== 'touch' && controlOf(event.target) !== quiet) quiet = null;
    if (hold !== null && !hold.held && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > HOLD_SLOP) {
      clearTimeout(waiting);
      hold = null;
    }
  });
  const lift = (event: PointerEvent): void => {
    if (hold === null) return;
    const held = hold.held;

    hold = null;
    clearTimeout(waiting);
    if (!held) return;
    lingering = setTimeout(hide, TIP_LINGER_MS);

    // The click a long press ends with is the tip's, not the control's.
    if (event.type === 'pointerup') {
      const drop = (click: Event): void => {
        click.preventDefault();
        click.stopImmediatePropagation();
      };

      window.addEventListener('click', drop, { capture: true, once: true, signal });
      setTimeout(() => window.removeEventListener('click', drop, { capture: true }), CLICK_MS);
    }
  };

  on('pointerup', lift);
  on('pointercancel', lift);
  // A long press the page answers itself, as a row's menu, shows no tip; one it leaves alone shows the tip and not the browser's menu.
  on('contextmenu', (event) => {
    if (hold === null) return;
    if (event.defaultPrevented) {
      clearTimeout(waiting);
      hold = null;
      hide();
    } else {
      event.preventDefault();
    }
  }, false);
  // Escape hides a tip the pointer showed, and goes no further; with the keyboard's focus, or no tip, it goes on to a menu or a dialog.
  on('keydown', (event) => {
    if (event.key !== 'Escape' || shown === null) return;
    if (!focused) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    hide();
  });
  on('scroll', () => hide());
  on('resize', () => hide());
  on('blur', (event) => event.target === window && hide());
  signal.addEventListener('abort', hide);
}
