// A press that holds a mic, which the hold-to-talk button (holdToTalk.tsx) and the composer's mic (composerFeature.tsx) share: the pointer
// that pressed and where, whether it slid clearly away (`HOLD_CANCEL_PX`) and whether it lasted past `HOLD_PRESS_MS`. The hold-to-talk key (`keyHold`) is the same press made with a key.
// How long a press lasted is what its events' times say, so a busy page, whose timers and events run late, never takes a tap for a hold.
import { matchesKeyCombo } from '@volant/shared/settings/keyCombo';
import type { KeyCombo } from '@volant/shared/settings/keyCombo';

/**
 * How far a finger may go from where it pressed or from the button's middle, whichever is nearer, before its release cancels: about one
 * button's width, so a finger that rolls or drifts on a large touch screen still holds it, and only a slide clearly away cancels.
 */
export const HOLD_CANCEL_PX = 80;
/** How long a press on the composer's mic lasts before it is a hold, which sends the box on its release, rather than a tap, which turns dictation on or off. */
export const HOLD_PRESS_MS = 300;
/** The line while the finger is slid away from a hold in the composer's box, whose words stay there. */
export const HOLD_KEEP = 'Release to keep without sending';
/** Why a hold ended before its release, which {@link holdLost} says. */
export const HOLD_LOST = {
  hidden: 'the page went into the background',
  blur: 'the window lost focus',
  touch: 'the browser took the touch',
  otherMic: 'another mic started',
  offline: 'the connection to Volant Code was lost',
  gone: 'the button went away',
  moved: 'the conversation changed during the hold',
} as const;
/** What a hold that ended before its release says: where its words went, or with none, only why. */
export const holdLost = (why: string, heard: boolean): string => (heard ? `Hold to talk sent nothing: ${why}. What you said is below the draft.` : `Dictation stopped: ${why}.`);

/** What a press tells the mic it holds. */
export interface PressCalls {
  /** The round part of the pressed element, whose middle the distance is measured from. */
  disc(zone: Element): Element;
  /** A press began: true takes it, so the press is the mic's alone (no focus, text selection, scrolling or long-press menu). */
  down(event: PointerEvent): boolean;
  /** The press lasted `HOLD_PRESS_MS`, clearly away from the button or not: called while it is down, or on a busy page only just before `up`. */
  held?(away: boolean): void;
  /** The finger moved, clearly away from the button or not. */
  slid(away: boolean): void;
  /** Released, clearly away from the button or not, and whether the press was a hold; on a busy page `held` may have been called for one that was not. */
  up(away: boolean, held: boolean): void;
  /** The browser took the press, as for a scroll or a system gesture, or the button lost it before its release. */
  lost(): void;
}

/** The pointer handlers for the pressed element, and whether a click is a press's own, which the press already handled. */
export function pressHold(calls: PressCalls) {
  /** The pointer holding the button, so a second finger changes nothing. */
  let pointer: number | null = null;
  /** Where and when the held pointer pressed, and whether it was clearly away where it was last. */
  let press = { x: 0, y: 0, at: 0, away: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether a pointer pressed since the last click, so the click that follows its release is the press's own. */
  let pressed = false;

  /** Whether a point is clearly away: farther than `HOLD_CANCEL_PX` from both where the finger pressed and the round button's middle. */
  const slidOff = (zone: Element, x: number, y: number): boolean => {
    const disc = calls.disc(zone).getBoundingClientRect();

    return Math.min(Math.hypot(x - press.x, y - press.y), Math.hypot(x - (disc.left + disc.right) / 2, y - (disc.top + disc.bottom) / 2)) > HOLD_CANCEL_PX;
  };
  const done = (): void => {
    pointer = null;
    clearTimeout(timer);
    timer = undefined;
  };

  const handlers = {
    onPointerDown: (event: PointerEvent): void => {
      if (event.button !== 0) {
        return;
      }

      pressed = true;

      // A second finger changes nothing; a new first pointer replaces one whose release never came, as when the button went away under it.
      if (pointer !== null && event.isPrimary === false) {
        return;
      }

      if (!calls.down(event)) {
        return;
      }

      done();
      event.preventDefault();
      pointer = event.pointerId;
      press = { x: event.clientX, y: event.clientY, at: event.timeStamp, away: false };

      // The button keeps the pointer's moves and its release wherever the finger goes; a pointer the browser no longer has throws.
      try {
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
      } catch {
        // Its moves and release still come while it stays over the button.
      }

      if (calls.held !== undefined) {
        const held = calls.held;

        timer = setTimeout(() => {
          timer = undefined;
          held(press.away);
        }, HOLD_PRESS_MS);
      }
    },
    onPointerMove: (event: PointerEvent): void => {
      if (event.pointerId === pointer) {
        press = { ...press, away: slidOff(event.currentTarget as Element, event.clientX, event.clientY) };
        calls.slid(press.away);
      }
    },
    onPointerUp: (event: PointerEvent): void => {
      if (event.pointerId !== pointer) {
        return;
      }

      const away = press.away || slidOff(event.currentTarget as Element, event.clientX, event.clientY);
      const held = event.timeStamp - press.at >= HOLD_PRESS_MS;
      const waiting = timer !== undefined;

      done();
      if (held && waiting) calls.held?.(away);
      calls.up(away, held);
    },
    onPointerCancel: (event: PointerEvent): void => {
      if (event.pointerId === pointer) {
        done();
        calls.lost();
      }
    },
    onLostPointerCapture: (event: PointerEvent): void => {
      if (event.pointerId === pointer) {
        done();
        calls.lost();
      }
    },
    // Windows' press and hold, which a browser takes for a right click, opens no menu.
    onContextMenu: (event: Event): void => event.preventDefault(),
  };

  return {
    handlers,
    /**
     * Whether a click is a press's own, which its pointer handlers already handled: one that follows a pointer's press; a click from the
     * keyboard (`detail` 0) never is.
     */
    owns(event: MouseEvent): boolean {
      const own = pressed && event.detail !== 0;

      pressed = false;
      return own;
    },
  };
}

export type PressHandlers = ReturnType<typeof pressHold>['handlers'];

/** The line while the hold-to-talk key is held, which Esc cancels. */
export const KEY_CANCEL_HINT = 'Esc to cancel';
/** Why a key's hold ended before its release: the window lost focus or the page went into the background, so its release may never come. */
export type KeyLost = 'blur' | 'hidden';

/** What a hold of the hold-to-talk key tells the mic it holds: a press shorter than `HOLD_PRESS_MS` is a tap. */
export interface KeyCalls {
  /** The key went down: true takes the press. */
  down(): boolean;
  /** The press lasted `HOLD_PRESS_MS`, as a pointer's (`PressCalls.held`). */
  held?(): void;
  /** The key or one of its modifiers was released, and whether the press was a hold. */
  up(held: boolean): void;
  /** Whether the hold is still the press's: false once another mic or a lost target ended it, so Esc goes to the page again. */
  active(): boolean;
  /** Esc was pressed while the key was down. */
  cancel(): void;
  lost(cause: KeyLost): void;
}

export interface KeyHoldPorts {
  /** The key combination held to talk, null with none. */
  combo(): KeyCombo | null;
  /** The mic a press of the key holds, chosen as the key goes down; null leaves the key to the page. */
  pick(event: KeyboardEvent): KeyCalls | null;
  readonly window: Pick<Window, 'addEventListener'>;
  readonly document: Pick<Document, 'addEventListener' | 'visibilityState'>;
  readonly signal: AbortSignal;
}

/**
 * Holds a mic with a key combination: the first keydown, not its repeats, starts the press, which is a hold once it lasts `HOLD_PRESS_MS`, so
 * the OS's key repeat delay does not matter. The release of its key or of one of its modifiers ends it; Esc cancels it; the window losing focus
 * or the page going into the background ends it too, since the release may then never come. Keys an input method composes with are its own.
 */
export function keyHold({ combo, pick, window: view, document: page, signal }: KeyHoldPorts): void {
  let press: { calls: KeyCalls; combo: KeyCombo; at: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The code of a key whose press ended while it is still down, as when Ctrl was released first, so its repeats do not type. */
  let stillDown: string | null = null;

  /** Ends the press under way, giving its calls. */
  const done = (): KeyCalls | undefined => {
    const was = press;

    press = null;
    clearTimeout(timer);
    timer = undefined;
    return was?.calls;
  };
  /** Keeps a key event the press claims from the browser and from the page's other key handlers, such as the list's F8. */
  const claim = (event: KeyboardEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };

  view.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }

      if (event.code === stillDown && event.repeat) {
        claim(event);
        return;
      }

      if (press !== null) {
        if (event.key === 'Escape' && press.calls.active()) {
          claim(event);
          // The key, still down, may go on repeating until its own release.
          stillDown = press.combo.code;
          done()!.cancel();
        } else if (event.code === press.combo.code) {
          // The held key's repeats neither type nor scroll.
          claim(event);
        }

        return;
      }

      const wanted = combo();

      if (event.repeat || wanted === null || !matchesKeyCombo(event, wanted)) {
        return;
      }

      const calls = pick(event);

      if (calls === null) {
        return;
      }

      claim(event);

      if (!calls.down()) {
        return;
      }

      press = { calls, combo: wanted, at: event.timeStamp };
      stillDown = null;
      timer = setTimeout(() => {
        timer = undefined;
        press?.calls.held?.();
      }, HOLD_PRESS_MS);
    },
    { capture: true, signal },
  );
  view.addEventListener(
    'keyup',
    (event) => {
      if (event.code === stillDown) {
        stillDown = null;
        claim(event);
        return;
      }

      if (press === null) {
        return;
      }

      const { combo: keys, at } = press;
      const own = event.code === keys.code;
      const released = own || (keys.ctrl && !event.ctrlKey) || (keys.alt && !event.altKey) || (keys.shift && !event.shiftKey) || (keys.meta && !event.metaKey);

      if (released) {
        claim(event);
        // A modifier released first ends the hold; the key, still down, may go on repeating until its own release.
        stillDown = own ? null : keys.code;

        const held = event.timeStamp - at >= HOLD_PRESS_MS;
        const waiting = timer !== undefined;
        const calls = done()!;

        if (held && waiting) calls.held?.();
        calls.up(held);
      }
    },
    { capture: true, signal },
  );

  const lose = (cause: KeyLost): void => {
    stillDown = null;
    done()?.lost(cause);
  };

  view.addEventListener('blur', () => lose('blur'), { signal });
  page.addEventListener('visibilitychange', () => page.visibilityState === 'hidden' && lose('hidden'), { signal });
  signal.addEventListener('abort', () => done());
}

/** Input types that take no typing, so the hold-to-talk key works while one has focus. */
const NOT_TYPED = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/**
 * Whether the hold-to-talk key may act where the focus is: not while a menu, a modal dialog or the composer's `@` or `/` list is open, nor
 * with focus in a dialog, the console (whose terminal takes Ctrl+Space), or a text field other than the composer's box.
 */
export function keyFree(page: Pick<Document, 'activeElement' | 'body' | 'querySelector'>): boolean {
  if (page.querySelector('[aria-modal="true"], [role="menu"], [data-menu][data-open], dialog[open], #composer-list:not([hidden])') !== null) {
    return false;
  }

  const focused = page.activeElement;

  if (focused === null || focused === page.body) {
    return true;
  }

  if (focused.closest('.xterm, [role="dialog"], dialog') !== null) {
    return false;
  }

  if (focused.closest('#composer') !== null) {
    return true;
  }

  const typed =
    focused.tagName === 'TEXTAREA' || focused.tagName === 'SELECT' || (focused.tagName === 'INPUT' && !NOT_TYPED.has((focused as HTMLInputElement).type)) || (focused as HTMLElement).isContentEditable === true;

  return !typed;
}

/** Why a key's hold ended before its release, which {@link holdLost} says. */
export const keyLostWhy = (cause: KeyLost): string => (cause === 'blur' ? HOLD_LOST.blur : HOLD_LOST.hidden);
