/**
 * The mic button and the live words, drawn by the web page in the composer and in a question card's Comment field: the button starts and stops
 * dictation, which puts what you say into the box, and the words still being heard show dimmed after its text.
 */
import type { PlainKey } from '@volant/shared/language/texts';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import type { PressHandlers } from './pressHold.js';

/** The mic's state: off, starting until dictation listens, or listening. */
export type MicState = 'off' | 'starting' | 'listening';

/** The key of each state's tooltip of a mic button. */
export type MicTips = Readonly<Record<MicState, PlainKey>>;

/** The composer's mic's tooltips. */
export const COMPOSER_MIC_TIPS: MicTips = { off: 'conversation.mic.off.tip', starting: 'conversation.mic.starting.tip', listening: 'conversation.mic.listening.tip' };
/** A question card's mic's tooltips: its words go into the Comment field, and nothing goes until you answer. */
export const CARD_MIC_TIPS: MicTips = { off: 'conversation.cardMic.off.tip', starting: 'conversation.cardMic.starting.tip', listening: 'conversation.cardMic.listening.tip' };

/** The key of each state's name. */
const NAME: Record<MicState, PlainKey> = { off: 'conversation.mic.off.status', starting: 'conversation.mic.starting.status', listening: 'conversation.mic.listening.status' };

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
  const tip = t(tips[state]);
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
          {t(look === 'away' ? 'conversation.hold.keep.note' : 'conversation.mic.keySend.note')}
        </span>
      )}
      <button
        class={`mic ${state}${look === null ? '' : look === 'away' ? ' cancel' : ' held'}`}
        type="button"
        disabled={disabled}
        data-tip={tip}
        aria-label={`${t(NAME[state])}. ${tip}`}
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
 * A text box that takes dictation, with the words still being heard dimmed right after its text: a copy of the text, transparent, with the live
 * words after it, laid out in the box's own place, so they continue the text's line and settle in place. While live words show (`live`), the
 * taller of the two sets the height and this element scrolls both; otherwise the text box grows and scrolls by itself (composer.css). New live
 * words, and the text once they settle or go, scroll into view at their end.
 */
export function LiveBox({ class: classes, text, live, children }: { class: string; text: string; live: string; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(live);
  const shown = live !== '';

  const toEnd = (): void => {
    for (const one of [box.current!, box.current!.querySelector('textarea')!]) one.scrollTop = one.scrollHeight;
  };

  useLayoutEffect(() => {
    if (live === last.current) return;
    last.current = live;
    toEnd();
  }, [live]);
  // The keyboard opening, a turned phone or a narrower column moves the end of the words still being heard out of view.
  useLayoutEffect(() => {
    if (!shown || typeof ResizeObserver !== 'function') return undefined;

    const observer = new ResizeObserver(toEnd);

    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [shown]);

  return (
    <div class={`live-box ${classes}${shown ? ' live-showing' : ''}`} ref={box}>
      {children}
      <div class="live-mirror">
        <span class="mirror-text" aria-hidden="true">
          {shown ? text : ''}
        </span>
        <span class="live-words" aria-live="polite" hidden={!shown} data-lead={shown && text !== '' && !/\s$/.test(text) ? ' ' : ''}>
          {live}
        </span>
      </div>
    </div>
  );
}
