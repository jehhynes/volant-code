// The page's toast: up to three cards at the page's bottom right, newest at the bottom, or on mobile at the screen's top, newest at the top
// (toast.css). A card's tone follows a button kind: `default`, `primary` or `danger`. It goes with its ×, Escape, a swipe or a mouse drag sideways,
// or once its time is up; a sticky card has no time.
import type { IconTone } from '@volant/shared/list/marks';
import type { VNode } from 'preact';
import { mount, unmount } from './island.js';

/**
 * The card's kind, after the button kind it follows: `danger` for a failure, `primary` for the one card the operator should act on, such as
 * Update ready, `default` for anything else, a refusal that only says "not now" included.
 */
export type ToastTone = 'default' | 'primary' | 'danger';

/** A card's one button, under its message: pressing it runs it and closes the card. */
export interface ToastAction {
  label: string;
  run(): void;
}

export interface ToastOptions {
  action?: ToastAction | null;
  /** The codicon in place of the tone's: `info`, or `warning` for `danger`. */
  icon?: string;
  /** The icon's color, as a needs-you alert's state: muted unless told; a `danger` or `primary` card colors its own. */
  iconTone?: IconTone;
  /** No time: the card stays until it is dismissed, and a newer card never drops it while another can go. */
  sticky?: boolean;
}

export interface ToastMessage {
  text: string;
  tone: ToastTone;
  action: ToastAction | null;
  icon: string;
  iconTone: IconTone;
  sticky: boolean;
}

/** How long a card shows on a visible page with the pointer and the focus off the toast: a default one, and a danger one or one with an action. */
export const TOAST_MS = 6_000;
export const TOAST_LONG_MS = 10_000;
/** How often the page counts that time. */
const TOAST_TICK_MS = 1_000;
/** The most cards shown; a new one drops the oldest. */
const TOAST_MOST = 3;
/** How far a drag goes before it is a drag, not a press, and how fast a flick that takes the card. */
const DRAG_PX = 6;
const FLICK_PX_PER_MS = 0.5;
/** How long after its last move a release still counts that move's speed. */
const FLICK_MS = 100;
/** How long after a drag ends that its click still comes. */
const CLICK_MS = 400;

interface Card extends ToastMessage {
  id: number;
  /** How long it has shown, counted on a visible page with the pointer and the focus off the toast. */
  shown: number;
  /** Going: fading, or sliding off the way it was swiped. */
  leaving: boolean;
}

/** A card: its icon, the message, its action, a `primary` button on a `primary` card and a default one otherwise, and its ×. */
function ToastCard({ card, leave }: { card: Card; leave: (id: number) => void }): VNode {
  return (
    // `toast-primary`, not `primary`, which would restyle the card's buttons (shell.css).
    <div class={`toast toast-${card.tone}${card.leaving ? ' leaving' : ''}`} role={card.tone === 'danger' ? 'alert' : 'status'} data-toast={card.id}>
      <span class={`codicon codicon-${card.icon} toast-icon${card.iconTone === 'muted' ? '' : ` tone-${card.iconTone}`}`} aria-hidden="true"></span>
      <div class="toast-body">
        <span class="toast-text">{card.text}</span>
        {card.action === null ? null : (
          <button
            type="button"
            class={`dialog-button toast-action${card.tone === 'primary' ? ' primary' : ''}`}
            data-action="toast-action"
            onClick={() => {
              leave(card.id);
              card.action?.run();
            }}
          >
            {card.action.label}
          </button>
        )}
      </div>
      <button type="button" class="icon dismiss" data-action="toast-dismiss" data-tip="Dismiss" aria-label="Dismiss" onClick={() => leave(card.id)}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </div>
  );
}

export interface Toast {
  /** Shows a card, `danger` unless told; the same text again moves that card to the bottom and starts its time again. */
  show(text: string, tone?: ToastTone, options?: ToastOptions): void;
  /** Closes every card, or every card of `tone`. */
  clear(tone?: ToastTone): void;
  /** Shows why something was refused or failed, or with null closes the refusals shown. */
  refuse(text: string | null): void;
  /** The newest card, or null. */
  current(): ToastMessage | null;
  close(): void;
}

let active: Toast | null = null;

/**
 * Shows a message in the page's toast: a failure as `danger`, the default, any other as `default`. For modules that do not hold the page's
 * toast, such as its requests; does nothing before the page starts or after it closes.
 */
export function showToast(text: string, tone: ToastTone = 'danger', options?: ToastOptions): void {
  active?.show(text, tone, options);
}

/** Closes the page's toast's cards, or only those of `tone`. */
export function clearToast(tone?: ToastTone): void {
  active?.clear(tone);
}

/**
 * The page's toast, drawn into `host`. Its cards' time counts only on a visible page with the pointer and the focus off the toast, the pointer
 * leaving it starting the count again.
 */
export function toast(host: HTMLElement): Toast {
  let cards: Card[] = [];
  let next = 0;
  let hovered = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const listening = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(name: K, listener: (event: HTMLElementEventMap[K]) => void): void => host.addEventListener(name, listener, { signal: listening.signal });

  const shownCards = (): Card[] => cards.filter((card) => !card.leaving);
  const draw = (): void => {
    mount(host, <>{cards.map((card) => <ToastCard key={card.id} card={card} leave={leave} />)}</>);

    if (timer !== null && shownCards().length === 0) {
      clearInterval(timer);
      timer = null;
    }
  };
  /** Takes a card off once its fade or slide ends: at once where nothing moves, as with reduced motion. */
  function leave(id: number): void {
    const card = cards.find((one) => one.id === id && !one.leaving);

    if (card === undefined) return;
    card.leaving = true;
    draw();

    const remove = (): void => {
      cards = cards.filter((one) => one.id !== id);
      if (!listening.signal.aborted) draw();
    };
    const moving = host.querySelector<HTMLElement>(`[data-toast="${id}"]`)?.getAnimations?.() ?? [];

    if (moving.length === 0) remove();
    else void Promise.allSettled(moving.map((one) => one.finished)).then(remove);
  }
  const tick = (): void => {
    if (hovered || document.hidden || host.contains(document.activeElement)) {
      for (const card of cards) card.shown = 0;
      return;
    }

    for (const card of shownCards()) {
      if (card.sticky) continue;
      card.shown += TOAST_TICK_MS;
      if (card.shown >= (card.tone === 'danger' || card.action !== null ? TOAST_LONG_MS : TOAST_MS)) leave(card.id);
    }
  };
  /** Starts the count again from now, so a card shown, or the pointer leaving, between two counts still gets its whole time. */
  const restart = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = setInterval(tick, TOAST_TICK_MS);
  };

  // A finger's touch counts as over the toast until the browser sends a leave, which it may never send, so only a mouse or pen holds it.
  on('pointerover', (event) => void (hovered = event.pointerType !== 'touch'));
  // The 1-second count could miss a short hover, so leaving the toast starts its time again.
  on('pointerleave', () => {
    hovered = false;
    for (const card of cards) card.shown = 0;
    if (timer !== null) restart();
  });
  on('keydown', (event) => {
    const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-toast]') : null;

    if (event.key === 'Escape' && card !== null) {
      event.preventDefault();
      leave(Number(card.dataset['toast']));
    }
  });

  // A swipe, or a mouse drag to the right, takes a card with it: past a third of its width, or on a flick, it goes that way; short of that it
  // springs back. A finger may swipe either way.
  on('pointerdown', (event) => {
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-toast]') : null;

    if (element === null || event.button !== 0) return;
    const id = Number(element.dataset['toast']);
    const touch = event.pointerType === 'touch';
    const start = event.clientX;
    let last = { x: start, t: event.timeStamp };
    let speed = 0;
    let dragged = 0;
    let moved = false;
    // The gesture ends with its pointer, wherever it is released, or with the toast.
    const drag = new AbortController();
    const signal = AbortSignal.any([drag.signal, listening.signal]);

    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== event.pointerId) return;
      dragged = touch ? move.clientX - start : Math.max(0, move.clientX - start);
      if (move.timeStamp > last.t) speed = (move.clientX - last.x) / (move.timeStamp - last.t);
      last = { x: move.clientX, t: move.timeStamp };
      if (!moved && Math.abs(dragged) < DRAG_PX) return;
      moved = true;
      element.setPointerCapture?.(event.pointerId);
      element.classList.add('dragging');
      element.style.transform = `translateX(${dragged}px)`;
      element.style.opacity = String(Math.max(0.2, 1 - Math.abs(dragged) / element.offsetWidth));
    }, { signal });

    const end = (up: PointerEvent): void => {
      if (up.pointerId !== event.pointerId) return;
      drag.abort();
      element.classList.remove('dragging');
      if (!moved) return;

      // The click a drag ends with is not a press of the button it started on.
      const drop = (click: Event): void => {
        click.preventDefault();
        click.stopPropagation();
      };

      window.addEventListener('click', drop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', drop, { capture: true }), CLICK_MS);

      // A flick is the speed of the last move, so a drag held still before the release is not one.
      const flick = up.timeStamp - last.t < FLICK_MS && Math.abs(speed) > FLICK_PX_PER_MS && Math.sign(speed) === Math.sign(dragged);

      if (up.type === 'pointerup' && dragged !== 0 && (Math.abs(dragged) > element.offsetWidth / 3 || flick)) {
        element.style.transform = `translateX(${Math.sign(dragged) * (element.offsetWidth + 24)}px)`;
        element.style.opacity = '0';
        leave(id);
      } else {
        element.style.transform = '';
        element.style.opacity = '';
      }
    };

    window.addEventListener('pointerup', end, { signal });
    window.addEventListener('pointercancel', end, { signal });
  });

  const box: Toast = {
    show: (text, tone = 'danger', { action = null, icon = tone === 'danger' ? 'warning' : 'info', iconTone = 'muted', sticky = false } = {}) => {
      const same = shownCards().find((card) => card.text === text);
      const message = { text, tone, action, icon, iconTone, sticky };

      if (same !== undefined) {
        // It moves to the bottom, as the newest.
        Object.assign(same, message, { shown: 0 });
        cards = [...cards.filter((card) => card !== same), same];
      } else {
        cards.push({ ...message, id: next++, shown: 0, leaving: false });

        // Past the most, the oldest cards but the new one go, sticky ones last.
        const older = shownCards().slice(0, -1);

        for (const old of [...older.filter((card) => !card.sticky), ...older.filter((card) => card.sticky)].slice(0, older.length + 1 - TOAST_MOST)) leave(old.id);
      }
      restart();
      draw();
    },
    clear: (tone) => {
      for (const card of shownCards()) if (tone === undefined || card.tone === tone) leave(card.id);
    },
    refuse: (text) => (text === null ? box.clear('danger') : box.show(text, 'danger')),
    current: () => {
      const card = shownCards().at(-1);

      return card === undefined ? null : { text: card.text, tone: card.tone, action: card.action, icon: card.icon, iconTone: card.iconTone, sticky: card.sticky };
    },
    close: () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
      cards = [];
      listening.abort();
      unmount(host);

      if (active === box) {
        active = null;
      }
    },
  };

  active = box;
  return box;
}
