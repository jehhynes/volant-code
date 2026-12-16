/**
 * The line under a message or a reply, drawn by the web page for every message and reply: its marks on the left and its time at the right. The copy button and error marks always show; the
 * optional marks (a dictated message's) and every item's time show only with Show message details on; without it only the
 * first item after a day's divider shows its time, and the others show theirs only while hovered (HoverTime).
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

/**
 * The time of an item whose time is not shown, as a shown one reads (its day is the divider's), visible only while the item is hovered or
 * holds the focus, and never on a touch screen.
 */
export function HoverTime({ at }: { at: number }) {
  return (
    <time class="hover-time" dateTime={new Date(at).toISOString()}>
      {timeAt(at, at, 'time')}
    </time>
  );
}

/** Whether an item shows its time: with message details on every timed item does, otherwise only the first after a day's divider. */
export function stamped(timed: boolean, details: boolean, divider: boolean): boolean {
  return timed && (details || divider);
}

/**
 * The line: its marks on the left, a reply's Show more or Show less centred, and, when `shown`, its time at the right; with `hover`, a time
 * not shown sits there while hovered, so the line is always drawn and keeps its room. Nothing with none.
 */
export function MetaLine({ marks, center = null, at, shown, hover = false }: { marks: readonly (VNode | null)[]; center?: VNode | null; at: number; shown: boolean; hover?: boolean }) {
  const left = marks.filter((mark) => mark !== null);

  return left.length === 0 && center === null && !shown && !hover ? null : (
    <div class="meta">
      {left.length === 0 ? null : <span class="meta-marks">{left}</span>}
      {center}
      {shown ? <StampTime at={at} /> : hover ? <HoverTime at={at} /> : null}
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
        {/* What holds it is answered or cleared in the terminal; a message behind another waits on that one, and one behind a question on its card. */}
        {item.hold.on === 'queue' || item.hold.on === 'question' || openConsole == null ? null : (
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

/** A message from another session's mark: who sent it, such as "From the child Codex session c1"; null for the operator's. */
export function senderMark(item: MessageView): VNode | null {
  return item.fromLabel === undefined ? null : (
    <span class="sender-mark">
      <span class="codicon codicon-type-hierarchy-sub" aria-hidden="true"></span>
      <span>{item.fromLabel}</span>
    </span>
  );
}

/** Why an unsent message waits, as its meta line says it. */
export function holdText(hold: MessageHold): string {
  switch (hold.on) {
    case 'permission':
      return 'Waits for your answer to the permission prompt';
    case 'queue':
      return 'Waits behind your earlier message';
    case 'question':
      return 'Waits for your answer to the question';
    default:
      return `Waits: ${hold.reason}`;
  }
}
