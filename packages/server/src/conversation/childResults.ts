import { t } from '@volant/shared/language/serverTexts';
import { join } from 'node:path';
import { frozenNow, NO_REPLY, turnEnd, PARENT_STOPPED, RESULT_REPLY_BYTES, RESULT_SETTLE_MS, resultMessage, undeliveredNote } from '@volant/domain/conversation/childResults';
import type { ChildResult, TurnEnd } from '@volant/domain/conversation/childResults';
import { redactCredentials } from '@volant/domain/reports/credential';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session } from '@volant/domain/model';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ChildResultQueries } from '../db/childResults.js';
import type { ConversationQueries } from '../db/conversation.js';
import type { SessionQueries } from '../db/sessions.js';
import type { WorkQueries } from '../db/work.js';

/** What child results read and write. */
export interface ChildResultsDeps {
  results: Pick<ChildResultQueries, 'open' | 'allOpen' | 'openFor' | 'announced' | 'freeze' | 'undelivered' | 'claim' | 'unclaim' | 'carriedBy' | 'carried'>;
  sessions: Pick<SessionQueries, 'session' | 'sessionsFor'>;
  work: Pick<WorkQueries, 'workItem'>;
  /** A harness's name as the page shows it, such as Claude. */
  harnessLabel(harness: string): string;
  /** Sends `text` from session `from` to session `to` on the operator's message path (`ConversationService.sessionMessage`). */
  message(from: string, to: string, text: string): { queued: boolean; id: string } | { refused: string };
  /** Why the session's harness takes no message until its program, which shuts down, is replaced; null while it does (`ConversationService.restarting`). */
  restarting(session: Session): string | null;
  /** Adds a note to the session's conversation. */
  note(sessionId: string, text: string): void;
  conversations: Pick<ConversationQueries, 'message' | 'messagesFrom' | 'lastReplyAfter' | 'firstMessageSince'>;
  /** The folder a reply too long for its message is written to, in the Volant Code folder of the parent's environment. */
  folder: string;
  writeFile(path: string, text: string): void;
  now(): number;
  /** Runs `check` again after `ms`, once a turn's end has stood long enough to freeze its result. */
  later(ms: number, check: () => void): void;
  /** Settles the work item if its parent's turn end waited only on its children (`children-settled`). */
  settle(workItemId: number): void;
  log(line: string, level?: LogLevel): void;
}

/** The text's longest start of at most `bytes` UTF-8 bytes, never splitting a character. */
function cutTo(text: string, bytes: number): string {
  let used = 0;
  let end = 0;

  for (const char of text) {
    used += Buffer.byteLength(char);

    if (used > bytes) break;

    end += char.length;
  }

  return text.slice(0, end);
}

/**
 * Child sessions' results for their parents: one opens when the server accepts the parent's start or message, the parent's later messages join
 * it, and it freezes once the child is idle with no background work after them (`frozenNow`), keeping the child's last reply of the span, cut to
 * `RESULT_REPLY_BYTES` with the whole text in a file, and the artifacts it announced meanwhile.
 */
export class ChildResults {
  #waiting = false;
  #delivering = false;
  #again = false;
  /** Children whose parent asked to stop them; their result ends with nothing pushed once the stop ends them. */
  readonly #parentStops = new Set<string>();
  /** Each open result's turn end as first observed, which bounds its reply and artifacts though the operator starts another turn meanwhile. */
  readonly #ends = new Map<number, TurnEnd>();
  /** When this server started: a message of a span still open from before then was never typed, or may not have been. */
  readonly #startedAt: number;

  constructor(private readonly deps: ChildResultsDeps) {
    this.#startedAt = deps.now();
  }

  /** The parent's start (`messageId` null) or message opened or joined the child's result; nothing for a message already gone, as one not sent. */
  opened(childId: string, parentId: string, messageId: string | null): void {
    const message = messageId === null ? null : this.deps.conversations.message(messageId);

    if (messageId !== null && message === null) {
      return;
    }

    const open = this.deps.results.openFor(childId, parentId, message?.ord ?? 0, this.deps.now());

    // A message that joins the result extends its span past a turn end seen before.
    this.#ends.delete(open.id);
  }

  /**
   * The child announced the file at `path` as an artifact: one of its open result, also from a reply read late after the turn ended, unless a
   * message the parent did not send started another turn since.
   */
  announced(childId: string, path: string): void {
    const open = this.deps.results.open(childId);
    const end = open === null ? undefined : this.#ends.get(open.id);

    if (open !== null && (end === undefined || this.deps.conversations.firstMessageSince(childId, open.fromOrd, end.at, open.parentId) === null)) {
      this.deps.results.announced(childId, path);
    }
  }

  /**
   * The parent asked to stop the child: once the stop ends it, its open result ends stopped with nothing pushed. A stop that fails leaves the
   * result to end as the child's turn does. A stop of an idle child, with no open result, marks nothing, so a later turn's result stands.
   */
  stoppedByParent(childId: string): void {
    if (this.deps.results.open(childId) !== null) this.#parentStops.add(childId);
  }

  /**
   * A message from a session never reached its recipient, and nothing resends it. A parent's message to its child fails the child's result. A
   * result's message to its parent leaves the parent the note that it did not arrive, and lets the work item settle; while the parent's harness restarts, the result waits
   * instead. Another message leaves its
 * sender the note that it did not arrive.
   */
  lost(message: ConversationMessage, error: string): void {
    const open = this.deps.results.open(message.sessionId);

    if (open !== null && open.parentId === message.fromSession) {
      // The parent's agent reads the cause, so it is in English.
      this.#freeze(open, 'failed', `The message did not reach the session: ${error}`);
      this.#deliver();
      return;
    }

    const carried = message.fromSession === undefined ? null : this.deps.results.carried(message.id, message.fromSession, message.sessionId);
    const parent = this.deps.sessions.session(message.sessionId);
    const child = carried === null ? null : this.deps.sessions.session(carried.childId);

    // The change that ends the wait runs `check` again, which delivers it.
    if (carried !== null && parent !== null && this.deps.restarting(parent) !== null) {
      this.deps.results.unclaim(carried.id);
      return;
    }

    if (carried !== null && parent !== null && child !== null) {
      this.deps.results.carriedBy(carried.id, message.id);
      this.deps.note(parent.id, `${undeliveredNote(this.#name(child), this.deps.harnessLabel(parent.harness), carried.outcome)} ${error}`);
      this.deps.settle(parent.workItemId);
      return;
    }

    // A message between work items' sessions: its sender's note said it was sent.
    if (message.fromSession !== undefined && parent !== null) {
      this.deps.note(message.fromSession, t('session.messageToNotReached.error', { session: this.#name(parent), why: error }));
    }
  }

  /**
   * Freezes every open result whose span has ended, checking again later while a child's turn end has yet to stand long enough, then delivers
   * the frozen ones. It runs on every change to a session or a conversation, and at the server's start.
   */
  check(): void {
    let settling = false;

    for (const result of this.deps.results.allOpen()) {
      const child = this.deps.sessions.session(result.childId);
      const span = this.deps.conversations.messagesFrom(result.childId, result.parentId, result.fromOrd);
      const stale = span.find((message) => message.delivery === 'open' && message.at < this.#startedAt);
      const seen = this.#ends.get(result.id) ?? (stale === undefined ? turnEnd(result, child, span) : null);

      if (seen !== null && !this.#ends.has(result.id)) {
        this.#ends.set(result.id, seen);
      }

      const frozen = stale !== undefined ? { outcome: 'failed' as const, cause: 'The server restarted before it typed the message, so Volant Code did not send it.' } : frozenNow(this.deps.now(), result, child, span, seen);

      if (frozen !== null && frozen.outcome === 'stopped' && this.#parentStops.delete(result.childId)) {
        this.#ends.delete(result.id);
        this.deps.results.freeze(result.id, 'stopped', null, PARENT_STOPPED, this.deps.now(), true);
        // Nothing goes to the parent, so its work item settles now if it waited only on this result.
        this.deps.settle(child!.workItemId);
      } else if (frozen !== null) {
        this.#freeze(result, frozen.outcome, frozen.cause, seen);
      } else if (seen !== null) {
        settling = true;
      }
    }

    if (settling && !this.#waiting) {
      this.#waiting = true;
      this.deps.later(RESULT_SETTLE_MS, () => {
        this.#waiting = false;
        this.check();
      });
    }

    this.#deliver();
  }

  /**
   * Delivers each frozen result to its parent as a message from the child, in the order they froze, under a claim taken first: a parent that
   * takes no message now gives the claim back, so a later run delivers it, and holds back the results after it; once the message is added, the
   * claim stays, so none is delivered twice. A parent that is gone (stopped, failed, replaced, or its work item done) gets a note instead.
   */
  #deliver(): void {
    // A delivery adds a message, whose change runs `check` again: that run waits for this one, which then runs again, so results go in order.
    if (this.#delivering) {
      this.#again = true;
      return;
    }

    this.#delivering = true;

    try {
      do {
        this.#again = false;
        this.#deliverOnce();
      } while (this.#again);
    } finally {
      this.#delivering = false;
    }
  }

  #deliverOnce(): void {
    const waiting = new Set<string>();

    for (const result of this.deps.results.undelivered()) {
      if (waiting.has(result.parentId) || !this.deps.results.claim(result.id, this.deps.now())) {
        continue;
      }

      const parent = this.deps.sessions.session(result.parentId);
      const child = this.deps.sessions.session(result.childId);

      if (parent === null || child === null) {
        continue;
      }

      const name = this.#name(child);

      if (this.#gone(parent)) {
        this.deps.results.carriedBy(result.id, '');
        this.deps.note(parent.id, undeliveredNote(name, this.deps.harnessLabel(parent.harness), result.outcome));
        continue;
      }

      const sent = this.deps.message(child.id, parent.id, resultMessage(this.deps.harnessLabel(child.harness), child.id, result));

      if ('refused' in sent) {
        this.deps.results.unclaim(result.id);
        waiting.add(result.parentId);
        this.deps.log(`session ${child.id}: its result waits for session ${parent.id}: ${sent.refused}`, 'debug');
      } else {
        this.deps.results.carriedBy(result.id, sent.id);
      }
    }
  }

  #name(child: Session): string {
    return t('session.namedSession.label', { harness: this.deps.harnessLabel(child.harness), id: String(child.id) });
  }

  /**
   * Whether the parent takes no result: the operator stopped it, its turn or session failed, a newer session replaced it, or its work item is
   * done.
   */
  #gone(parent: Session): boolean {
    return (
      parent.outcome === 'stopped' ||
      parent.outcome === 'failed' ||
      parent.state === 'failed' ||
      this.deps.sessions.sessionsFor(parent.workItemId).at(-1)?.id !== parent.id ||
      this.deps.work.workItem(parent.workItemId)?.status === 'done'
    );
  }

  /**
   * Freezes the result with the child's last reply of its span, which ends before the first message after the turn's end that its parent did not
   * send, as the operator's next one; with neither a reply nor a file, a finished turn's result fails. A credential in the reply or the cause, as from quoted output, goes nowhere.
   */
  #freeze(result: ChildResult, outcome: NonNullable<ChildResult['outcome']>, cause: string | null, end: TurnEnd | null = null): void {
    this.#ends.delete(result.id);
    // A parent's stop belongs to the result it was asked during, so it cannot swallow a later one's.
    this.#parentStops.delete(result.childId);

    const after = end === null ? null : this.deps.conversations.firstMessageSince(result.childId, result.fromOrd, end.at, result.parentId);
    const found = this.deps.conversations.lastReplyAfter(result.childId, result.fromOrd, after?.ord ?? null)?.opening ?? null;
    const reply = found === null ? null : redactCredentials(found);
    let kept = reply;

    // A turn cut off or interrupted can end idle, as one that finished does.
    if (outcome === 'done' && found === null && result.artifacts.length === 0) {
      [outcome, cause] = ['failed', NO_REPLY];
    }

    if (reply !== null && Buffer.byteLength(reply) > RESULT_REPLY_BYTES) {
      const path = join(this.deps.folder, `${result.childId}-${result.id}.md`);
      const cut = cutTo(reply, RESULT_REPLY_BYTES);

      try {
        this.deps.writeFile(path, reply);
        kept = `${cut}\n\n[The reply is cut here; the whole reply is in ${path.replaceAll('\\', '/')}.]`;
      } catch (error) {
        this.deps.log(`session ${result.childId}: its long reply could not be written to ${path}: ${String(error)}`, 'warn');
        kept = `${cut}\n\n[The reply is cut here; Volant Code could not write the whole reply to a file.]`;
      }
    }

    if (this.deps.results.freeze(result.id, outcome, kept, cause === null ? null : redactCredentials(cause), this.deps.now())) {
      this.deps.log(`session ${result.childId}: its result for session ${result.parentId} ended ${outcome}`);
    }
  }
}
