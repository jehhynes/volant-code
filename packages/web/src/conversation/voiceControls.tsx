/**
 * The mic button and the live words, drawn by the web page in the composer and in a question card's Comment field: the button starts and stops
 * dictation, which puts what you say into the box, and the words still being heard show dimmed after its text.
 */
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { HOLD_KEEP, KEY_CANCEL_HINT } from './pressHold.js';
import type { PressHandlers } from './pressHold.js';

/** The mic's state: off, starting until dictation listens, or listening. */
export type MicState = 'off' | 'starting' | 'listening';

/** What a hold of the composer's mic does, which its tooltips end with. */
const HOLD_TIP = 'Hold to talk and send the box on release; slide away to keep the words without sending.';
/** The composer's mic's tooltip while it is off. */
export const MIC_OFF_TIP = `Tap to start dictation: what you say goes into the box, and you send it. ${HOLD_TIP}`;
/** A mic button's tooltip from the click until dictation listens. */
export const MIC_STARTING_TIP = 'Starting the microphone… Click to stop dictation.';
/** The composer's mic's tooltip while it listens. */
export const MIC_LISTENING_TIP = `Volant Code is taking dictation into the box. Tap to stop dictation. ${HOLD_TIP}`;
/** The line over the composer's mic while the hold-to-talk key holds it; a press's hold shows none, which only covered the box (operator decision 2026-12-15). */
export const MIC_KEY_SEND = `Release to send. ${KEY_CANCEL_HINT}`;

/** The tooltip of each state of a mic button. */
export type MicTips = Readonly<Record<MicState, string>>;

/** The composer's mic's tooltips. */
export const COMPOSER_MIC_TIPS: MicTips = { off: MIC_OFF_TIP, starting: `Starting the microphone… Tap to stop dictation. ${HOLD_TIP}`, listening: MIC_LISTENING_TIP };
/** A question card's mic's tooltips: its words go into the Comment field, and nothing goes until you answer. */
export const CARD_MIC_TIPS: MicTips = {
  off: 'Start dictation: what you say goes into the comment, and you answer.',
  starting: MIC_STARTING_TIP,
  listening: 'Volant Code is taking dictation into the comment. Click to stop dictation.',
};

const NAME: Record<MicState, string> = { off: 'Mic off', starting: 'Starting', listening: 'Listening' };

/**
 * A hold of the composer's mic: its press's handlers, and whether a hold sends the box on release (`held`, or `key` held with the hold-to-talk
 * key) or is slid away (`away`); null while none is.
 */
export interface MicHold {
  readonly handlers: PressHandlers;
  readonly look: 'held' | 'away' | 'key' | null;
  /** Whether a click is a press's own, which the handlers already handled. */
  owns(event: MouseEvent): boolean;
}

/**
 * A mic button: an outlined mic while off; while on, a filled mic in the accent color on the pressed background, ringed by a turning arc while
 * it starts and pulsing while it listens. A click turns dictation on while it is off (`start`), else off (`stop`). The state's name leads the
 * accessible name. With `hold`, the press is its own: a tap turns dictation on or off; a hold shows no line, slid away a line with a close mark,
 * and the hold-to-talk key's hold a line with what its release does. A touch or a pen closes the on-screen keyboard: the press
 * takes no focus from the text box, which Send would then keep, and bring the keyboard back.
 */
export function MicButton({ state, start, stop, tips = COMPOSER_MIC_TIPS, hold, disabled = false }: { state: MicState; start(): void; stop(): void; tips?: MicTips; hold?: MicHold; disabled?: boolean }) {
  const tip = tips[state];
  const look = hold?.look ?? null;
  const touched = useRef(false);
  const closeKeyboard = (): void => {
    if (touched.current && document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
  };

  return (
    <>
      {look === null || look === 'held' ? null : (
        <span class={`mic-hold-line ${look}`} role="status">
          {look === 'away' ? <span class="codicon codicon-close" aria-hidden="true"></span> : null}
          {look === 'away' ? HOLD_KEEP : MIC_KEY_SEND}
        </span>
      )}
      <button
        class={`mic ${state}${look === null ? '' : look === 'away' ? ' cancel' : ' held'}`}
        type="button"
        disabled={disabled}
        data-tip={tip}
        aria-label={`${NAME[state]}. ${tip}`}
        aria-pressed={state === 'off' && look === null ? 'false' : 'true'}
        aria-busy={state === 'starting' ? 'true' : undefined}
        {...hold?.handlers}
        onPointerDown={(event) => {
          touched.current = event.pointerType === 'touch' || event.pointerType === 'pen';
          hold?.handlers.onPointerDown(event);
        }}
        onPointerUp={(event) => {
          hold?.handlers.onPointerUp(event);
          // Without a hold, the click starts dictation, so the keyboard closes after it and moves no button from under it.
          if (hold !== undefined) closeKeyboard();
        }}
        onClick={(event) => {
          if (hold?.owns(event) !== true) {
            if (state === 'off') start();
            else stop();
            closeKeyboard();
          }
        }}
      >
        <span class="mic-glyph">
          <span class={`codicon codicon-${look === 'away' ? 'close' : state === 'off' && look === null ? 'mic' : 'mic-filled'}`} aria-hidden="true"></span>
          {state === 'starting' && look !== 'away' ? <span class="mic-ring" aria-hidden="true"></span> : null}
        </span>
      </button>
    </>
  );
}

/** Text with dictated words joined to its end: after a space unless it is empty or already ends in white space. */
export function joinWords(text: string, words: string): string {
  return text === '' || /\s$/.test(text) ? `${text}${words}` : `${text} ${words}`;
}

/**
 * Joins dictated words to the end of a box's text (`joinWords`) and scrolls them into view. A caret at the end stays at the end, so what is typed
 * next goes after them; another caret or selection stays where it was, its direction set again, which setRangeText drops. Gives the box's new text.
 */
export function appendWords(box: HTMLTextAreaElement, words: string): string {
  const { selectionStart, selectionEnd, selectionDirection } = box;
  const end = box.value.length;

  box.setRangeText(joinWords(box.value, words).slice(end), end, end, 'preserve');
  if (selectionStart === end) box.setSelectionRange(box.value.length, box.value.length);
  else box.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  box.scrollTop = box.scrollHeight;
  return box.value;
}

/**
 * The words still being heard, dimmed right after a box's text: a copy of the text, laid out as the box lays it out but transparent, with the
 * live words after it, so they continue the text's line and settle in place. Its stylesheet lays it over or under the box.
 */
export function LiveWords({ text, live, mirror }: { text: string; live: string; mirror: RefObject<HTMLDivElement | null> }) {
  const shown = live !== '';

  return (
    <div class="live-mirror" ref={mirror}>
      <span class="mirror-text" aria-hidden="true">
        {shown ? text : ''}
      </span>
      <span class="live-words" aria-live="polite" hidden={!shown} data-lead={shown && text !== '' && !/\s$/.test(text) ? ' ' : ''}>
        {live}
      </span>
    </div>
  );
}

/**
 * Sizes a box with `size` to its text, and while live words show, to them too: live words that wrap past the text add their height to its
 * bottom padding, so the box's scroll range and the copy's match at any height. The box keeps its scroll, or its end in view, which the browser
 * would change as the padding goes and comes back.
 */
export function fitLive(box: HTMLTextAreaElement, mirror: HTMLElement, live: boolean, size: (box: HTMLTextAreaElement) => void): void {
  const top = box.scrollTop;
  const atEnd = box.scrollHeight - box.clientHeight - top < 2;

  box.style.paddingBottom = '';
  size(box);

  const extra = live ? Math.max(0, mirror.scrollHeight - box.scrollHeight) : 0;

  if (extra > 0) {
    box.style.paddingBottom = `${(parseFloat(getComputedStyle(box).paddingBottom) || 0) + extra}px`;
    size(box);
  }

  box.scrollTop = atEnd ? box.scrollHeight : top;
  mirror.scrollTop = box.scrollTop;
}

/**
 * Fits a box and its live words at every draw (`fitLive`) and whenever the box's width changes, as on a turned phone or a resized column, which
 * wraps the text and the copy anew; and scrolls new live words into view at its end.
 */
export function useLiveWords(box: RefObject<HTMLTextAreaElement | null>, mirror: RefObject<HTMLDivElement | null>, live: string, size: (box: HTMLTextAreaElement) => void): void {
  const fit = useRef(() => {});

  fit.current = () => {
    if (box.current !== null && mirror.current !== null) fitLive(box.current, mirror.current, live !== '', size);
  };
  useLayoutEffect(() => fit.current());
  useEffect(() => {
    const element = box.current;

    if (element === null || typeof ResizeObserver !== 'function') {
      return undefined;
    }

    let width = element.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth !== width) {
        width = element.offsetWidth;
        fit.current();
      }
    });

    observer.observe(element);
    return () => observer.disconnect();
  }, [box.current]);
  useLayoutEffect(() => {
    if (live !== '' && box.current !== null && mirror.current !== null) {
      box.current.scrollTop = box.current.scrollHeight;
      mirror.current.scrollTop = box.current.scrollTop;
    }
  }, [live]);
}
