// The page's toast: up to three cards at the page's bottom right, newest at the bottom, or on mobile at the screen's top, newest at the top
// (toast.css). A card's tone follows a button kind: `default`, `primary` or `danger`. It goes with its ×, Escape
// or once its time is up; a sticky card has no time. The toast is for a message with no place of its own: an error about a field or control
// stays beside it, and what the operator should fix goes in the bell.
import type { IconTone } from '@volant/shared/list/marks';
import type { VNode } from 'preact';
import { t } from '../language/pageTexts.js';
import { mount, unmount } from './island.js';

/**
 * The card's kind, after the button kind it follows: `danger` for a failure, `primary` for the one card the operator should act on, such as
 * Update ready, `default` for anything else, a refusal that only says "not now" included. A card's action is a `primary` button on a
 * `primary` card and the default button otherwise, since the red fill is for a destructive confirm.
 */
export type ToastTone = 'default' | 'primary' | 'danger';

/** A card's one button, under its message: pressing it runs it and closes the card. */
export interface ToastAction {
  label: string;
  run(): void;
  /** The card stays and its button shows a spinner instead, as for a reload, which replaces the page. */
  stays?: true;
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
/** How long an action's card shows its check: on a phone the card covers Back (operator decision 2026-12-25). */
export const TOAST_DONE_MS = 1_000;
/** The most cards shown; a new one drops the oldest. */
const TOAST_MOST = 3;

interface Card extends ToastMessage {
  id: number;
  /** How long it has shown, counted on a visible page with the pointer and the focus off the toast. */
  shown: number;
  /** Going: fading. */
  leaving: boolean;
}

/** An action's card while the action runs. Its words stay as it ends, so nothing moves. */
export interface ToastWork {
  /** The action is done: the spinner turns into a check, and the card goes after {@link TOAST_DONE_MS}. */
  done(): void;
  /** The action failed: the card says why instead, or a new one where it was dismissed. */
  failed(why: string, tone?: ToastTone): void;
  /** The action never ran: the card goes. */
  close(): void;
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
            onClick={(event) => {
              if (card.action?.stays) event.currentTarget.setAttribute('aria-busy', 'true');
              else leave(card.id);
              card.action?.run();
            }}
          >
            {card.action.label}
          </button>
        )}
      </div>
      <button type="button" class="icon dismiss" data-action="toast-dismiss" data-tip={t('common.dismiss.label')} aria-label={t('common.dismiss.label')} onClick={() => leave(card.id)}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </div>
  );
}

export interface Toast {
  /** Shows a card, `danger` unless told; the same text again moves that card to the bottom and starts its time again. */
  show(text: string, tone?: ToastTone, options?: ToastOptions): void;
  /** Shows that an action runs which nothing else on the page shows, `text` naming it, until it ends. */
  working(text: string): ToastWork;
  /** Closes every card, or every card of `tone`. */
  clear(tone?: ToastTone): void;
  /** Closes the card that shows `text`. */
  remove(text: string): void;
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
  /** Takes a card off once its fade ends: at once where nothing moves, as with reduced motion. */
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

  const messageOf = (text: string, tone: ToastTone, { action = null, icon = tone === 'danger' ? 'warning' : 'info', iconTone = 'muted', sticky = false }: ToastOptions): ToastMessage => ({ text, tone, action, icon, iconTone, sticky });
  /** Shows a message as the newest card, `same` if given; gives the card. */
  const put = (message: ToastMessage, same?: Card): Card => {
    const card = same ?? { ...message, id: next++, shown: 0, leaving: false };

    Object.assign(card, message, { shown: 0 });
    cards = [...cards.filter((one) => one !== card), card];

    if (same === undefined) {
      // Past the most, the oldest cards but the new one go, sticky ones last.
      const older = shownCards().slice(0, -1);

      for (const old of [...older.filter((card) => !card.sticky), ...older.filter((card) => card.sticky)].slice(0, older.length + 1 - TOAST_MOST)) leave(old.id);
    }
    restart();
    draw();
    return card;
  };

  const box: Toast = {
    show: (text, tone = 'danger', options = {}) => void put(messageOf(text, tone, options), shownCards().find((card) => card.text === text)),
    working: (text) => {
      // A card of its own, whatever text another has, so only this action ends it.
      const card = put(messageOf(text, 'default', { icon: 'loading codicon-modifier-spin', sticky: true }));
      /** Changes the card in its place; false where it is gone. */
      const change = (message: Partial<Card>): boolean => {
        if (!shownCards().includes(card)) return false;
        Object.assign(card, message, { shown: 0 });
        restart();
        draw();
        return true;
      };

      return {
        done: () => {
          // Its own timer, which no other card's count starts again.
          if (change({ icon: 'check', sticky: false })) setTimeout(() => leave(card.id), TOAST_DONE_MS);
        },
        failed: (why, tone = 'danger') => {
          if (!change(messageOf(why, tone, {}))) box.show(why, tone);
        },
        close: () => leave(card.id),
      };
    },
    clear: (tone) => {
      for (const card of shownCards()) if (tone === undefined || card.tone === tone) leave(card.id);
    },
    remove: (text) => {
      for (const card of shownCards()) if (card.text === text) leave(card.id);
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
