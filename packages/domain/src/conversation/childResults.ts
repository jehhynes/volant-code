import { t } from '@volant/shared/language/serverTexts';
import type { Session } from '../model.js';
import type { ConversationMessage } from './conversation.js';
import { childLine } from './sender.js';
import { turnFailed } from '../sentence.js';

/** How a child session's result ended: its turn finished, failed, or was stopped. */
export type ResultOutcome = 'done' | 'failed' | 'stopped';

/**
 * A child session's result for its parent: it opens when the server accepts the parent's start or message, and runs until the child is idle with
 * no background work; messages the parent sends meanwhile join it. `fromOrd` is the conversation place of the message that opened it, 0 for the
 * start, so the result's reply is the child's last reply after it. Frozen once `outcome` is set.
 */
export interface ChildResult {
  id: number;
  childId: string;
  parentId: string;
  fromOrd: number;
  openedAt: number;
  /** The files the child announced as artifacts while the result was open. */
  artifacts: string[];
  outcome: ResultOutcome | null;
  /** The child's last reply of the span, cut to `RESULT_REPLY_BYTES` with the path of the whole text after it; null with none. */
  reply: string | null;
  /** Why a failed or stopped result ended. */
  cause: string | null;
  frozenAt: number | null;
  /** When delivery to the parent took it; once set, no later run delivers it again. */
  deliveredAt: number | null;
  /** The message that carries it to the parent, once added. */
  messageId: string | null;
}

/** How many UTF-8 bytes of a result's reply its message carries; a longer one is cut, and the whole text written to a file. */
export const RESULT_REPLY_BYTES = 16 * 1024;

/** Why a result fails whose turn ended with neither a reply nor a file, as one cut off or interrupted. */
export const NO_REPLY = 'Its turn ended with no reply that Volant Code could read.';

export const CHILD_STOPPED = 'stopped by the operator';

export const PARENT_STOPPED = 'stopped by its parent';

/** The message that brings a frozen result to the parent, under the line naming the child by its harness's label and ID (`childLine`). */
export function resultMessage(harness: string, id: string, result: Pick<ChildResult, 'outcome' | 'reply' | 'cause' | 'artifacts'>): string {
  const envelope = childLine(harness, id);

  if (result.outcome !== 'done') {
    return `${envelope} ${result.outcome === 'failed' ? `failed: ${result.cause ?? 'unknown'}` : (result.cause ?? CHILD_STOPPED)}`;
  }

  const artifacts = result.artifacts.length === 0 ? '' : `\n\nArtifacts:\n${result.artifacts.map((path) => `- ${path}`).join('\n')}`;

  return `${envelope} finished:\n${result.reply ?? '(no reply)'}${artifacts}`;
}

/** The note in a gone parent's conversation that its child's result did not reach it. */
export function undeliveredNote(child: string, parentHarness: string, outcome: ChildResult['outcome']): string {
  return t(outcome === 'done' ? 'session.childFinishedUndelivered.note' : outcome === 'failed' ? 'session.childFailedUndelivered.note' : 'session.childStoppedUndelivered.note', { child, parent: parentHarness });
}

/**
 * How long a turn's end must stand before its result freezes: a harness reports the end (a hook, a roster read) apart from the transcript that
 * holds the turn's last reply, which the conversation reads moments later.
 */
export const RESULT_SETTLE_MS = 3000;

/** What freezes a result: its outcome, why for a failure, and the child's last reply of the span. */
export type Frozen = { outcome: ResultOutcome; cause: string | null };

/** The end of a span's turn: when the child's state said it, and why for a failed turn, else null. */
export type TurnEnd = { at: number; failed: string | null };

type ResultChild = Pick<Session, 'state' | 'stateAt' | 'stateDetail' | 'outcome' | 'outcomeDetail'>;
type SpanMessage = Pick<ConversationMessage, 'delivery' | 'error' | 'pastedAt' | 'at'>;

/**
 * The end of the span's turn the child shows now: idle or failed after the span's last message was written, so the idle state from before a
 * message never ends that message's result; null otherwise.
 */
export function turnEnd(result: Pick<ChildResult, 'openedAt'>, child: ResultChild | null, span: readonly SpanMessage[]): TurnEnd | null {
  if (child === null || span.some((message) => message.delivery === 'open')) {
    return null;
  }

  const since = Math.max(result.openedAt, ...span.map((message) => message.pastedAt ?? message.at));

  if ((child.state !== 'idle' && child.state !== 'failed') || child.stateAt <= since) {
    return null;
  }

  return { at: child.stateAt, failed: child.state === 'failed' ? (child.stateDetail ?? 'unknown error') : null };
}

/**
 * Whether an open result freezes now, and how. It waits while a message of its span is not delivered yet, while the child is in a turn or runs
 * background work, whose state stays a turn's. The span's turn end (`seen`, the first one observed, else
 * the one the child shows now) ends it once it stood `RESULT_SETTLE_MS` at `now`, so a turn the operator starts meanwhile does not replace it. An
 * ended child ends the result: stopped when the operator stopped it, else failed with why. A message whose delivery is uncertain fails it.
 */
export function frozenNow(now: number, result: Pick<ChildResult, 'openedAt'>, child: ResultChild | null, span: readonly SpanMessage[], seen: TurnEnd | null = null): Frozen | null {
  if (child === null) {
    return { outcome: 'failed', cause: 'The child session is gone.' };
  }

  if (span.some((message) => message.delivery === 'open')) {
    return null;
  }

  const lost = span.find((message) => message.delivery === 'uncertain');

  if (lost !== undefined) {
    return { outcome: 'failed', cause: `Volant Code could not confirm that the message reached the session: ${lost.error ?? 'unknown'}` };
  }

  if (child.state === 'ended') {
    return child.outcome === 'stopped' ? { outcome: 'stopped', cause: CHILD_STOPPED } : { outcome: 'failed', cause: child.outcomeDetail ?? 'The session ended.' };
  }

  const end = seen ?? turnEnd(result, child, span);

  if (end === null || now < end.at + RESULT_SETTLE_MS) {
    return null;
  }

  return end.failed !== null ? { outcome: 'failed', cause: turnFailed(end.failed) } : { outcome: 'done', cause: null };
}
