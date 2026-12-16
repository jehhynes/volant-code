import { join } from 'node:path';
import { frozenNow, RESULT_REPLY_CHARS, RESULT_SETTLE_MS } from '@volant/domain/conversation/childResults';
import type { ChildResult } from '@volant/domain/conversation/childResults';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ChildResultQueries } from '../db/childResults.js';
import type { ConversationQueries } from '../db/conversation.js';
import type { SessionQueries } from '../db/sessions.js';

/** What child results read and write. */
export interface ChildResultsDeps {
  results: Pick<ChildResultQueries, 'open' | 'allOpen' | 'openFor' | 'announced' | 'freeze' | 'result'>;
  sessions: Pick<SessionQueries, 'session'>;
  conversations: Pick<ConversationQueries, 'message' | 'messagesFrom' | 'lastReplyAfter'>;
  /** The folder a reply too long for its message is written to, in the Volant Code folder of the parent's environment. */
  folder: string;
  writeFile(path: string, text: string): void;
  now(): number;
  /** Runs `check` again after `ms`, once a turn's end has stood long enough to freeze its result. */
  later(ms: number, check: () => void): void;
  /** Hears a result frozen, which goes to its parent. */
  frozen(result: ChildResult): void;
  log(line: string, level?: LogLevel): void;
}

/**
 * Child sessions' results for their parents: one opens when the server accepts the parent's start or message, the parent's later messages join
 * it, and it freezes once the child is idle with no background work after them (`frozenNow`), keeping the child's last reply of the span, cut to
 * `RESULT_REPLY_CHARS` with the whole text in a file, and the artifacts it announced meanwhile.
 */
export class ChildResults {
  #waiting = false;

  constructor(private readonly deps: ChildResultsDeps) {}

  /** The parent's start (`messageId` null) or message opened or joined the child's result. */
  opened(childId: string, parentId: string, messageId: string | null): void {
    const ord = messageId === null ? 0 : (this.deps.conversations.message(messageId)?.ord ?? 0);

    this.deps.results.openFor(childId, parentId, ord, this.deps.now());
  }

  /** The child announced the file at `path` as an artifact. */
  announced(childId: string, path: string): void {
    this.deps.results.announced(childId, path);
  }

  /** A message the parent sent its child never reached it: the result fails with why, and nothing resends it. */
  lost(message: ConversationMessage, error: string): void {
    const open = this.deps.results.open(message.sessionId);

    if (open !== null && open.parentId === message.fromSession) {
      this.#freeze(open, 'failed', `The message did not reach the session: ${error}`);
    }
  }

  /** Freezes every open result whose span has ended, and checks again later while a child's turn end has yet to stand long enough. */
  check(): void {
    let settling = false;

    for (const result of this.deps.results.allOpen()) {
      const child = this.deps.sessions.session(result.childId);
      const span = this.deps.conversations.messagesFrom(result.childId, result.parentId, result.fromOrd);
      const frozen = frozenNow(this.deps.now(), result, child, span);

      if (frozen !== null) {
        this.#freeze(result, frozen.outcome, frozen.cause);
      } else if (child?.state === 'idle' || child?.state === 'failed') {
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
  }

  #freeze(result: ChildResult, outcome: NonNullable<ChildResult['outcome']>, cause: string | null): void {
    const reply = this.deps.conversations.lastReplyAfter(result.childId, result.fromOrd)?.opening ?? null;
    let kept = reply;

    if (reply !== null && reply.length > RESULT_REPLY_CHARS) {
      const path = join(this.deps.folder, `${result.childId}-${result.id}.md`);

      try {
        this.deps.writeFile(path, reply);
        kept = `${reply.slice(0, RESULT_REPLY_CHARS)}\n\n[The reply is cut here; the whole reply is in ${path.replaceAll('\\', '/')}.]`;
      } catch (error) {
        this.deps.log(`session ${result.childId}: its long reply could not be written to ${path}: ${String(error)}`, 'warn');
        kept = `${reply.slice(0, RESULT_REPLY_CHARS)}\n\n[The reply is cut here; Volant Code could not write the whole reply to a file.]`;
      }
    }

    if (this.deps.results.freeze(result.id, outcome, kept, cause, this.deps.now())) {
      this.deps.frozen(this.deps.results.result(result.id)!);
    }
  }
}
