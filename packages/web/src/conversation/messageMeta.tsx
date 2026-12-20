/**
 * The line under a message or a reply, drawn by the web page for every message and reply: its time, then its marks. Its time, Copy and marks
 * show or hide together: with Show message details on, and for a message whose delivery is held or not confirmed, the line always shows;
 * otherwise it shows only while its item is hovered or holds the keyboard's focus, and never on a touch screen. A reply's Show less always shows.
 */
import type { VNode } from 'preact';
import { timeAt } from '@volant/shared/time';
import type { MessageHold, MessageView } from '@volant/shared/routes/conversationRoutes';
import { fullTime } from '../shell/formatTime.js';

/** An item's time as shown: hour and minute, its full time as the tooltip. */
export function StampTime({ at }: { at: number }) {
  return (
    <time class="stamp" dateTime={new Date(at).toISOString()} data-tip={fullTime(at)}>
      {timeAt(at, at, 'time')}
    </time>
  );
}

/** The time of an item whose line shows only while the item is hovered or holds the focus, as a shown one reads (its day is the divider's). */
export function HoverTime({ at }: { at: number }) {
  return (
    <time class="hover-time" dateTime={new Date(at).toISOString()}>
      {timeAt(at, at, 'time')}
    </time>
  );
}

/** Whether an item's line, time included, always shows: with message details on, every timed item's does. */
export function stamped(timed: boolean, details: boolean): boolean {
  return timed && details;
}

/**
 * The line, in one order: a reply's Show less (`lead`), its time, its marks (Copy first), its actions. A line not `shown` shows all but its
 * lead only while the item is hovered or holds the keyboard's focus (`hover-meta`), and draws its time only with `hover`: `'first'` in the time's place,
 * where the line ends at the right edge, or `'last'` after the marks, so a reply's Copy keeps the left edge. Nothing with none.
 */
export function MetaLine({ marks, lead = null, at, shown, hover = false }: { marks: readonly (VNode | null)[]; lead?: VNode | null; at: number; shown: boolean; hover?: 'first' | 'last' | false }) {
  const left = marks.filter((mark) => mark !== null);

  return left.length === 0 && lead === null && !shown && hover === false ? null : (
    <div class={shown ? 'meta' : 'meta hover-meta'}>
      {lead}
      {shown ? <StampTime at={at} /> : hover === 'first' ? <HoverTime at={at} /> : null}
      {left.length === 0 ? null : <span class="meta-marks">{left}</span>}
      {!shown && hover === 'last' ? <HoverTime at={at} /> : null}
    </div>
  );
}

/** A dictated message's mark, with message details on: the mic glyph and "dictated"; null otherwise. */
export function voiceMark(item: { origin: string }, details: boolean): VNode | null {
  if (!details || item.origin !== 'voice') {
    return null;
  }

  return (
    <span class="voice-mark" data-tip="Dictated">
      <span class="codicon codicon-mic" aria-hidden="true"></span>
      <span>dictated</span>
    </span>
  );
}

/**
 * A message's mark for a held, uncertain or unconfirmed delivery, for its meta line; null otherwise. A held one offers Open console
 * (`openConsole`) while the session has one. An unconfirmed one offers Send again
 * (`resend`), which puts its text back in the composer and sends nothing; without `resend` it offers none.
 */
export function deliveryMark(item: MessageView, resend?: () => void, openConsole?: (() => void) | null): VNode | null {
  if (item.delivery === 'open' && item.hold !== undefined) {
    return (
      <>
        <span class="delivery held" role="status">
          <span class="codicon codicon-watch" aria-hidden="true"></span>
          <span>{holdText(item.hold)}</span>
        </span>
        {/* What holds it is answered or cleared in the terminal; a message behind another waits on that one. */}
        {item.hold.on === 'queue' || openConsole == null ? null : (
          <button class="resend" type="button" data-action="open-console" onClick={openConsole}>
            Open console
          </button>
        )}
      </>
    );
  }

  if (item.delivery === 'unconfirmed') {
    return (
      <>
        <span class="delivery uncertain" data-tip={item.error ?? ''}>
          Not confirmed
        </span>
        {resend === undefined ? null : (
          <button class="resend" type="button" onClick={resend}>
            Send again
          </button>
        )}
      </>
    );
  }

  return item.delivery === 'uncertain' ? (
    <span class="delivery uncertain" data-tip={item.error ?? ''}>
      uncertain
    </span>
  ) : null;
}

/** Why an unsent message waits, as its meta line says it. */
export function holdText(hold: MessageHold): string {
  switch (hold.on) {
    case 'permission':
      return 'Waits for your answer to the permission prompt';
    case 'queue':
      return 'Waits behind an earlier message';
    default:
      return `Waits: ${hold.reason}`;
  }
}
