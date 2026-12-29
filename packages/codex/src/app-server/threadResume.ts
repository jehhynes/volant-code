import { t } from '@volant/shared/language/serverTexts';
import { randomUUID } from 'node:crypto';
import type { HarnessEvent, SessionRunner, SessionLanesPort, SessionOperation } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { isThread } from '../view.js';
import { CodexRestarting } from './appServer.js';

/** The ports resuming an ended Codex app-server session uses. */
export interface ThreadResumePorts {
  session(id: string): Session | null;
  /** Whether the session is its work item's latest, which alone continues the work. */
  latest(session: Session): boolean;
  /** The session's lane, which a resume runs in after the operations admitted before it, such as a Stop. */
  lanes: Pick<SessionLanesPort, 'resume' | 'resuming'>;
  /**
   * The app-server runner, which joins the thread again, checking `check` before each write, with a report credential for `launchId`, and leaves
   * it.
   */
  runner: { resumeThread(session: Session, check?: () => string | null, launchId?: string): Promise<void> } & Pick<SessionRunner, 'stop'>;
  /** Tells the flow the session is held again under a launch. */
  send(event: Extract<HarnessEvent, { type: 'resumed' }>): void;
  /** Runs a resume as an operation the server's restart waits for. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Runs a resume no caller waits for, as such an operation; its failure is logged. */
  track(work: () => Promise<void>): void;
  log(line: string, level?: 'warn'): void;
}

/**
 * Resumes ended Codex app-server sessions, for a message typed to one or a resume in its terminal: joins its thread in the daemon with
 * the start's options and the current instructions, then holds the session again under a new launch. Each resume runs in the session's lane, so
 * a resume asked for while one runs finds the session running.
 */
export class ThreadResume {
  /**
   * The joins whose `thread/resume` was written, by session, each until its own SessionStart hook comes or it ends. A hook names no client or
   * launch, so a join's own hook is the first that comes while it runs; any other is another client's resume.
   */
  readonly #joins = new Map<string, Array<{ heard: boolean }>>();

  constructor(private readonly ports: ThreadResumePorts) {}

  /** Why the session cannot resume, or null once it runs. */
  resume(sessionId: string): Promise<string | null> {
    let stopped = false;

    return this.ports.run(() =>
      this.ports.lanes.resume(sessionId, (operation) => {
        const join = { heard: false };

        // Its own hook comes while it runs, or not at all, so one heard after it ended is another client's.
        return this.#join(sessionId, operation, () => stopped, join).finally(() => this.#forget(sessionId, join));
      }, (deadlineMs) => {
        const why = t('codex.resumeSlow.error', { seconds: String(deadlineMs / 1000) });

        this.ports.log(`session ${sessionId}: ${why}`, 'warn');
        return t('harness.tryAgain.error', { why });
      }, () => {
        stopped = true;
        return t('harness.stoppedWhileResuming.error', { session: sessionId });
      }),
    );
  }

  /**
   * A Codex SessionStart hook with source `resume` for an ended session: a client such as `codex resume --remote` resumed its
   * thread in the daemon, so Volant Code resumes the session too.
   */
  resumedElsewhere(sessionId: string): void {
    // A join that wrote its resume, a Stop may have taken the lane from it since, hears its own SessionStart hook first.
    const own = this.#joins.get(sessionId)?.find((join) => !join.heard);

    if (own !== undefined) {
      own.heard = true;
      return;
    }

    const session = this.ports.session(sessionId);

    // A resume running in the lane joins the thread itself.
    if (session?.state === 'ended' && !this.ports.lanes.resuming(sessionId)) {
      this.ports.track(() => this.resume(sessionId).then((refused) => {
        if (refused !== null) {
          this.ports.log(`session ${sessionId} was resumed in Codex, but Volant Code could not follow it: ${refused}`, 'warn');
        }
      }));
    }
  }

  /** Joins the thread again, decided at the write: the session must still be ended, and the latest of its work item. */
  async #join(sessionId: string, operation: SessionOperation, stopped: () => boolean, join: { heard: boolean }): Promise<string | null> {
    const session = this.ports.session(sessionId);

    if (session === null) {
      return t('harness.noSession.error', { id: String(sessionId) });
    }

    if (!isThread(session) || session.nativeSessionId === null) {
      return t('harness.cannotResume.note');
    }

    if (session.state !== 'ended') {
      return null;
    }

    if (!this.ports.latest(session)) {
      return t('harness.notLatest.note');
    }

    let written = false;
    // Minted before the join, which delivers a report credential for it, so the `resumed` that holds the session under it confirms that credential.
    const launchId = randomUUID();
    // Each write of the join, its resume and its instructions, goes only while it holds the lane, so a join a Stop or a later operation took the
    // lane from writes nothing more; the first one written registers the join for its SessionStart hook.
    const check = (): string | null => {
      if (!operation.current()) return t('harness.stoppedWhileResuming.error', { session: sessionId });
      if (!written) this.#joins.set(sessionId, [...(this.#joins.get(sessionId) ?? []), join]);
      written = true;
      return null;
    };

    try {
      await this.ports.runner.resumeThread(session, check, launchId);
    } catch (error) {
      if (operation.current()) {
        this.ports.log(`session ${sessionId} could not resume in the Codex daemon: ${String(error)}`, 'warn');

        // A join that subscribed before it failed is left, so a retry joins with no subscriber and delivers its own credential. A daemon that
        // shuts down drops it itself, and may exit before it answers.
        if (written && !(error instanceof CodexRestarting)) await this.#leave(sessionId, session.nativeSessionId, 'release', session.launchId ?? null);

        return t('codex.resumeFailed.error', { why: String(error) });
      }

      // A join that lost the lane before its resume was written left nothing to undo; one that lost it after leaves the thread below.
      if (!written) {
        return t('harness.changedWhileResuming.error', { session: sessionId });
      }
    }

    const after = this.ports.session(sessionId);

    // Delete during the join had no thread to leave, since the session was ended.
    if (after === null) {
      await this.#leave(sessionId, session.nativeSessionId, stopped() ? 'operator' : 'release');
      return t('harness.noSession.error', { id: String(sessionId) });
    }

    // A newer session that started meanwhile, as by Approve, continues the work, and a later operation past this one's deadline decided the
    // session, so this thread is left again unless the session runs.
    if (!this.ports.latest(after) || !operation.current()) {
      // A newer join that wrote its resume after a Stop or this one's deadline holds the thread; one yet to write joins it after the leave.
      if (after.state === 'ended' && !(this.#joins.get(sessionId) ?? []).some((one) => one !== join)) {
        // A Stop asked for during the join also ends a turn started in the thread meanwhile, which a release would leave running.
        await this.#leave(sessionId, after.nativeSessionId, stopped() ? 'operator' : 'release', after.launchId ?? null);
      }

      return this.ports.latest(after) ? t('harness.changedWhileResuming.error', { session: sessionId }) : t('harness.notLatest.note');
    }

    // A roster read may have held it again meanwhile, after a turn the operator started in its terminal.
    if (after.state === 'ended') {
      this.ports.log(`session ${sessionId} resumed in the Codex daemon`);
      this.ports.send({ type: 'resumed', sessionId, launchId });
    }

    return null;
  }

  #forget(sessionId: string, join: { heard: boolean }): void {
    const left = (this.#joins.get(sessionId) ?? []).filter((one) => one !== join);

    if (left.length > 0) {
      this.#joins.set(sessionId, left);
    } else {
      this.#joins.delete(sessionId);
    }
  }

  /**
   * Leaves the thread a join no longer holds, logging a failure, after which Volant Code may still follow the thread; with `launchId`, only while
   * the session still runs under it, so a resume made meanwhile keeps the thread.
   */
  async #leave(sessionId: string, threadId: string | null, reason: 'operator' | 'release', launchId: string | null = null): Promise<void> {
    const failure = await this.ports.runner.stop({ sessionId, shortId: threadId, ...(launchId === null ? {} : { launchId }) }, reason);

    if (failure !== null) {
      this.ports.log(`session ${sessionId} changed while it resumed, and leaving its Codex thread failed, so Volant Code may still follow it: ${failure.error}`, 'warn');
    }
  }
}
