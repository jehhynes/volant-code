// A press that holds a mic, which the hold-to-talk button (holdToTalk.tsx) and the composer's mic (composerFeature.tsx) share: the pointer
// that pressed, where and when, whether it slid clearly away (`HOLD_CANCEL_PX`), whether it lasted past `HOLD_PRESS_MS`, and how it ended,
// for the log line of the dictation end it causes (`PressEnd`).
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
