// A press that holds a mic, which the hold-to-talk button (holdToTalk.tsx) and the composer's mic (composerFeature.tsx) share: the pointer
// that pressed, where and when, whether it slid clearly away (`HOLD_CANCEL_PX`), whether it lasted past `HOLD_PRESS_MS`, and how it ended,
// for the log line of the dictation end it causes (`PressEnd`). The hold-to-talk key (`keyHold`) is the same press made with a key.
import { matchesKeyCombo } from '@volant/shared/settings/keyCombo';
import type { KeyCombo } from '@volant/shared/settings/keyCombo';
import type { PressEnd } from './pageVoice.js';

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
  /** The round part of the pressed element, whose middle and edge the distances are measured from. */
  disc(zone: Element): Element;
  /** A press began: true takes it, so the press is the mic's alone (no focus, text selection, scrolling or long-press menu). */
  down(event: PointerEvent): boolean;
  /** The press lasted `HOLD_PRESS_MS`, still down, clearly away from the button or not. */
  held?(away: boolean): void;
  /** The finger moved, clearly away from the button or not. */
  slid(away: boolean): void;
  /** Released, clearly away from the button or not, ending as `end` says. */
  up(away: boolean, end: PressEnd): void;
  /** The browser took the press, as for a scroll or a system gesture (`pointer-cancel`), or the button lost it before its release (`pointer-lost`). */
  lost(end: PressEnd, cause: 'pointer-cancel' | 'pointer-lost'): void;
}

/** The pointer handlers for the pressed element, and whether a click is a press's own, which the press already handled. */
export function pressHold(calls: PressCalls) {
  /** The pointer holding the button, so a second finger changes nothing. */
  let pointer: number | null = null;
  /** Where and when the held pointer pressed, where it was last, and whether it was clearly away there. */
  let press = { x: 0, y: 0, at: 0, lastX: 0, lastY: 0, away: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether a pointer pressed since the last click, so the click that follows its release is the press's own. */
  let pressed = false;

  /** How far a point is from where the finger pressed, and from the round button's middle and edge, 0 on it. */
  const distances = (zone: Element, x: number, y: number): { moved: number; middle: number; off: number } => {
    const disc = calls.disc(zone).getBoundingClientRect();
    const middle = Math.hypot(x - (disc.left + disc.right) / 2, y - (disc.top + disc.bottom) / 2);

    return { moved: Math.hypot(x - press.x, y - press.y), middle, off: Math.max(0, middle - disc.width / 2) };
  };
  /** Whether a point is clearly away: farther than `HOLD_CANCEL_PX` from both where the finger pressed and the button's middle. */
  const slidOff = (zone: Element, x: number, y: number): boolean => {
    const { moved, middle } = distances(zone, x, y);

    return Math.min(moved, middle) > HOLD_CANCEL_PX;
  };
  /** How the press at (x, y) at `at` ended. */
  const endOf = (zone: Element, x: number, y: number, at: number): PressEnd => {
    const { moved, off } = distances(zone, x, y);

    return { ms: Math.max(0, at - press.at), movedPx: moved, offPx: off };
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
      press = { x: event.clientX, y: event.clientY, at: event.timeStamp, lastX: event.clientX, lastY: event.clientY, away: false };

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
        press = { ...press, lastX: event.clientX, lastY: event.clientY, away: slidOff(event.currentTarget as Element, event.clientX, event.clientY) };
        calls.slid(press.away);
      }
    },
    onPointerUp: (event: PointerEvent): void => {
      if (event.pointerId !== pointer) {
        return;
      }

      const zone = event.currentTarget as Element;

      done();
      calls.up(press.away || slidOff(zone, event.clientX, event.clientY), endOf(zone, event.clientX, event.clientY, event.timeStamp));
    },
    onPointerCancel: (event: PointerEvent): void => {
      if (event.pointerId === pointer) {
        done();
        // A cancelled pointer's own point may be 0, 0, so the log says where it last was.
        calls.lost(endOf(event.currentTarget as Element, press.lastX, press.lastY, event.timeStamp), 'pointer-cancel');
      }
    },
    onLostPointerCapture: (event: PointerEvent): void => {
      if (event.pointerId === pointer) {
        done();
        calls.lost(endOf(event.currentTarget as Element, press.lastX, press.lastY, event.timeStamp), 'pointer-lost');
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
  /** The key is still down `HOLD_PRESS_MS` after it went down: the press is a hold. */
  held(): void;
  /** The key or one of its modifiers was released. */
  up(end: PressEnd): void;
  /** Whether the hold is still the press's: false once another mic or a lost target ended it, so Esc goes to the page again. */
  active(): boolean;
  /** Esc was pressed while the key was down. */
  cancel(end: PressEnd): void;
  lost(end: PressEnd, cause: KeyLost): void;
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
  let press: { calls: KeyCalls; at: number; combo: KeyCombo } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The code of a key whose press ended while it is still down, as when Ctrl was released first, so its repeats do not type. */
  let stillDown: string | null = null;

  /** Ends the press under way, giving it and how it ended at `at`. */
  const done = (at: number): { calls: KeyCalls; end: PressEnd } | null => {
    const was = press;

    press = null;
    clearTimeout(timer);
    timer = undefined;
    return was === null ? null : { calls: was.calls, end: { ms: Math.max(0, at - was.at), movedPx: 0, offPx: 0 } };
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
          const was = done(event.timeStamp)!;

          was.calls.cancel(was.end);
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

      press = { calls, at: event.timeStamp, combo: wanted };
      stillDown = null;
      timer = setTimeout(() => {
        timer = undefined;
        press?.calls.held();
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

      const held = press?.combo;

      if (held === undefined) {
        return;
      }

      const own = event.code === held.code;
      const released = own || (held.ctrl && !event.ctrlKey) || (held.alt && !event.altKey) || (held.shift && !event.shiftKey) || (held.meta && !event.metaKey);

      if (released) {
        claim(event);
        // A modifier released first ends the hold; the key, still down, may go on repeating until its own release.
        stillDown = own ? null : held.code;
        const was = done(event.timeStamp)!;

        was.calls.up(was.end);
      }
    },
    { capture: true, signal },
  );

  const lose = (cause: KeyLost, at: number): void => {
    const was = done(at);

    stillDown = null;
    was?.calls.lost(was.end, cause);
  };

  view.addEventListener('blur', (event) => lose('blur', event.timeStamp), { signal });
  page.addEventListener('visibilitychange', (event) => page.visibilityState === 'hidden' && lose('hidden', event.timeStamp), { signal });
  signal.addEventListener('abort', () => done(0));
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
