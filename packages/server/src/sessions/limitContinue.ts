import { timedOut, waitsOnLimit } from '@volant/domain/transitions/limit';
import type { FlowEvent } from '../flow/flow.js';
import type { Store } from '../db/store.js';
import type { Observations } from '@volant/domain/contract/harness';
import type { Session, SessionLimit } from '@volant/domain/model';

const CONTINUE_TEXT = 'Your usage limit has reset. Continue the task you were working on when the limit was reached; do not repeat work that is already complete.';

/** The ports continuing sessions after their usage limit use. */
export interface LimitContinuePorts {
  sessions: Pick<Store['sessions'], 'activeSessions' | 'session' | 'sessionsFor'>;
  work: Pick<Store['work'], 'workItem' | 'ticket'>;
  /** Whether Volant Code holds the session, so it types into it (`HarnessSessionView.held`); never into one in the operator's own window. */
  holds(session: Session): boolean;
  /** Its harness's read of the session, which says when the operator last typed in its own terminal (`Observations.typedAt`); null when it cannot read it. */
  observe(session: Session): Promise<Pick<Observations, 'typedAt'> | null>;
  /** Types the text into the session as the server's own message; why not when it cannot. */
  type(sessionId: string, text: string, guard: () => string | null): string | null;
  send(event: Extract<FlowEvent, { type: 'limit-attempt' | 'limit-skipped' }>): void;
  now(): number;
  log(line: string): void;
}

/**
 * Continues each session the server can type into whose limit's next attempt is due, by typing the continue text through the
 * conversation, when it is still its work item's running session under the launch the limit was found in. Input in its terminal since the
 * limit, other than the server's own typing, leaves it to the operator.
 */
export class LimitContinue {
  /** Sessions the server is continuing after their limit now, so a tick does not continue one twice. */
  readonly #continuing = new Set<string>();

  constructor(private readonly ports: LimitContinuePorts) {}

  async run(): Promise<void> {
    const now = this.ports.now();

    for (const session of this.ports.sessions.activeSessions()) {
      const limit = session.rateLimit;

      if (!waitsOnLimit(session) || limit == null || limit.nextAt > now || timedOut(limit, now) || this.#continuing.has(session.id) || !this.ports.holds(session)) {
        continue;
      }

      if (this.#stale(session.id, limit) !== null) {
        continue;
      }

      this.#continuing.add(session.id);

      try {
        const { typedAt: typed } = (await this.ports.observe(session)) ?? {};

        if (typed !== undefined) {
          const typedAt = typed[session.id];

          // The harness could not read the session's terminal; the next tick asks again.
          if (typedAt === undefined) {
            continue;
          }

          if (typedAt !== null && typedAt > limit.at) {
            this.ports.log(`session ${session.id} not continued after its usage limit: the operator typed in it`);
            this.ports.send({ type: 'limit-skipped', sessionId: session.id, reason: 'input' });
            continue;
          }
        }

        // The checks above awaited; a turn may have started, the work item changed or the session ended meanwhile.
        if (this.#stale(session.id, limit) !== null) {
          continue;
        }

        const refused = this.ports.type(session.id, CONTINUE_TEXT, () => this.#stale(session.id, limit, true));

        this.ports.log(`session ${session.id} continued after its usage limit, attempt ${limit.attempts + 1}${refused === null ? '' : `: ${refused}`}`);
        this.ports.send({ type: 'limit-attempt', sessionId: session.id, error: refused });
      } finally {
        this.#continuing.delete(session.id);
      }
    }
  }

  /**
   * Why the server no longer continues a session after `limit`, or null while it still should: the session still waits on that reading of the
   * limit, under the launch it was found in, with no attempt since, as its work item's latest session, with the work item running, or as a child
   * session of a work item not done; and its ticket not snoozed. The `queued` text of an attempt is checked when it is typed, after the attempt
   * was recorded, so it allows that one attempt.
   */
  #stale(sessionId: string, limit: SessionLimit, queued = false): string | null {
    const session = this.ports.sessions.session(sessionId);
    const item = session === null ? null : this.ports.work.workItem(session.workItemId);
    const attempts = session?.rateLimit?.attempts;

    if (session === null || item === null || !waitsOnLimit(session) || session.rateLimit?.at !== limit.at || (session.launchId ?? null) !== limit.launchId || (attempts !== limit.attempts && !(queued && attempts === limit.attempts + 1))) {
      return 'The session no longer waits on that usage limit.';
    }

    const runs = session.kind === 'child' ? item.status !== 'done' : (item.status === 'running' || item.status === 'setup') && this.ports.sessions.sessionsFor(item.id).at(-1)?.id === session.id;

    if (!runs || this.ports.work.ticket(item.ticketId)?.snoozed === true) {
      return 'The work item no longer runs that session.';
    }

    return null;
  }
}
