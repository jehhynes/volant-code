/**
 * The line under a message or a reply, drawn by the web page for every message and reply: its marks, then its time at the right. Its time, Copy and marks
 * show or hide together: with Show message details on, and for a message whose delivery is held or not confirmed, the line always shows;
 * otherwise it shows only while its item is hovered or holds the keyboard's focus, and never on a touch screen. An opened reply's
 * Show less always shows, with its Copy except on a touch screen.
 */
import type { VNode } from 'preact';
import { t, timeAt } from '../language/pageTexts.js';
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
 * The line, in one order: its marks (Copy first) and actions, a reply's Show less (`toggle`), then its time at the right edge. A line not `shown`
 * shows all but Show less and the Copy before it only while the item is hovered or holds the keyboard's focus (`hover-meta`), its time only with `hover`. Nothing with none.
 */
export function MetaLine({ marks, toggle = null, at, shown, hover = false }: { marks: readonly (VNode | null)[]; toggle?: VNode | null; at: number; shown: boolean; hover?: boolean }) {
  const left = marks.filter((mark) => mark !== null);

  return left.length === 0 && toggle === null && !shown && !hover ? null : (
    <div class={shown ? 'meta' : 'meta hover-meta'}>
      {left.length === 0 ? null : <span class="meta-marks">{left}</span>}
      {toggle}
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
    <span class="voice-mark" data-tip={t('conversation.message.dictated.tip')}>
      <span class="codicon codicon-mic" aria-hidden="true"></span>
      <span>{t('conversation.message.dictated.label')}</span>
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
            {t('common.openConsole.label')}
          </button>
        )}
      </>
    );
  }

  if (item.delivery === 'unconfirmed') {
    return (
      <>
        <span class="delivery uncertain">{because(t('conversation.message.notConfirmed.status'), item.error)}</span>
        {resend === undefined ? null : (
          <button class="resend" type="button" onClick={resend}>
            {t('common.sendAgain.label')}
          </button>
        )}
      </>
    );
  }

  return item.delivery === 'uncertain' ? <span class="delivery uncertain">{because(t('conversation.message.uncertain.status'), item.error)}</span> : null;
}

/** `state` with its reason, where one is known. */
const because = (state: string, reason: string | null | undefined): string => (reason ? `${state}: ${reason}` : state);

/** Why an unsent message waits, as its meta line says it. */
export function holdText(hold: MessageHold): string {
  switch (hold.on) {
    case 'permission':
      return t('conversation.message.heldPermission.status');
    case 'queue':
      return t('conversation.message.heldQueue.status');
    default:
      return t('conversation.message.held.status', { why: hold.reason });
  }
}
