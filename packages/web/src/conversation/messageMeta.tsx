/**
 * The line under a message or a reply, drawn by the web page for every message and reply: its marks on the left and its time at the right. The copy button and error marks always show; the
 * optional marks (a dictated message's) and every item's time show only with Show message details on; without it only the
 * first item after a day's divider shows its time, and the others have it as their tooltip.
 */
import type { VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { timeAt } from '@volant/shared/time';
import type { MessageHold, MessageView } from '@volant/shared/routes/conversationRoutes';
import { COPIED_MS } from '../shell/clipboard.js';
import { fullTime } from '../shell/formatTime.js';

/** An item's time as shown: hour and minute, its full time as the tooltip. */
export function StampTime({ at }: { at: number }) {
  return (
    <time class="stamp" dateTime={new Date(at).toISOString()} title={fullTime(at)}>
      {timeAt(at, at, 'time')}
    </time>
  );
}

/** Whether an item shows its time: with message details on every timed item does, otherwise only the first after a day's divider. */
export function stamped(timed: boolean, details: boolean, divider: boolean): boolean {
  return timed && (details || divider);
}

/** The line: its marks on the left and, when `shown`, its time at the right; otherwise the time is the line's tooltip. Nothing with neither. */
export function MetaLine({ marks, at, shown }: { marks: readonly (VNode | null)[]; at: number; shown: boolean }) {
  const left = marks.filter((mark) => mark !== null);

  return left.length === 0 && !shown ? null : (
    <div class="meta" title={shown ? undefined : fullTime(at)}>
      {left.length === 0 ? null : <span class="meta-marks">{left}</span>}
      {shown ? <StampTime at={at} /> : null}
    </div>
  );
}

/** A dictated message's mark, with message details on: the mic glyph and "dictated"; null otherwise. */
export function voiceMark(item: { origin: string }, details: boolean): VNode | null {
  if (!details || item.origin !== 'voice') {
    return null;
  }

  return (
    <span class="voice-mark" title="Dictated">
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
        <span class="delivery uncertain" title={item.error ?? ''}>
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
    <span class="delivery uncertain" title={item.error ?? ''}>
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
      return 'Waits behind your earlier message';
    default:
      return `Waits: ${hold.reason}`;
  }
}

/** The copy button under a reply, shown on hover or focus; it copies the reply's text and briefly confirms when copied. */
export function CopyReply({ onCopy }: { onCopy: () => Promise<boolean> | void }): VNode {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;

      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, []);

  const click = (): void => {
    void Promise.resolve()
      .then<boolean | void>(onCopy)
      .then(
        (ok) => {
          if (ok !== true || !mounted.current) {
            return;
          }

          if (timer.current !== null) {
            clearTimeout(timer.current);
          }

          setCopied(true);
          timer.current = setTimeout(() => {
            timer.current = null;

            if (mounted.current) {
              setCopied(false);
            }
          }, COPIED_MS);
        },
        () => {},
      );
  };

  return (
    <button
      class={`copy${copied ? ' copied' : ''}`}
      type="button"
      title={copied ? 'Copied' : 'Copy reply'}
      aria-label={copied ? 'Copied' : 'Copy reply to clipboard'}
      onClick={click}
    >
      <span class={`codicon ${copied ? 'codicon-check' : 'codicon-copy'}`} aria-hidden="true"></span>
    </button>
  );
}
