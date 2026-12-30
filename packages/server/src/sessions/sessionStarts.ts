import { t } from '@volant/shared/language/serverTexts';
import { existsSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { startAllowed } from '@volant/domain/harnesses/detection';
import type { HarnessDetection } from '../harnesses/detection.js';
import { join } from 'node:path';
import type { FlowEvent } from '../flow/flow.js';
import type { SessionQueries } from '../db/sessions.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { HarnessKind, Reconciled, StartResult, StopFailure, StopTarget } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { StartSession } from '@volant/domain/transitions/sessionStart';
import type { StopSession } from '@volant/domain/transitions/sessionStop';
import type { Registry } from '@volant/shared/registry';
import type { LaneOperation, SessionLanes } from './lanes.js';

/** What starting sessions and settling the starts a stopped server left reach. */
export interface SessionStartsDeps {
  harnesses: Pick<Registry<HarnessKind>, 'get' | 'all'>;
  sessions: Pick<SessionQueries, 'session' | 'activeSessions'>;
  /** Each session's lane, which a start runs in and which says whether a read of a session still applies. */
  lanes: Pick<SessionLanes, 'run' | 'readCheck'>;
  send(event: FlowEvent): void;
  /** Whether the server stopped, so a result that arrives after it changes nothing. */
  stopped(): boolean;
  log(line: string, level?: LogLevel): void;
  /** Why a session cannot run in a folder (`folderRefusal`); null when it can. */
  checkFolder(path: string): string | null;
  /**
   * Detection of the harnesses' programs: a start waits for a harness still Checking, so it runs what detection finds, and a start that finds
   * its program missing detects that harness again.
   */
  detection: Pick<HarnessDetection, 'settled' | 'status' | 'reason' | 'refresh'>;
  /** Whether a folder is a git checkout's top folder; {@link hasCheckout} unless replaced. */
  hasCheckout?(folder: string): boolean;
}

/** How long a start waits for a harness still Checking to get its first result. */
const SETTLE_MS = 15_000;

/** Whether `folder` is a git checkout's top folder, holding `.git` as a folder or, for a linked worktree, a file. */
export const hasCheckout = (folder: string): boolean => existsSync(join(folder, '.git'));

/**
 * Why a session cannot run in `path`: it does not exist, is not a folder, or reading it failed; null for a folder. The words name no path, since
 * a start's or resume's error reaches paired devices too.
 */
export function folderRefusal(path: string, stat: (path: string) => Stats | undefined = (one) => statSync(one, { throwIfNoEntry: false })): string | null {
  try {
    const found = stat(path);

    return found === undefined ? t('session.folder.missing.error') : found.isDirectory() ? null : t('session.folder.isFile.error');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;

    return typeof code === 'string' ? t('session.folder.itsUnreadCode.error', { code }) : t('session.folder.itsUnread.error');
  }
}

/**
 * Starts sessions through their harnesses, and settles the starts a stopped server left, asking again at each roster read until
 * each settles.
 */
export class SessionStarts {
  /** Sessions whose start no harness has settled yet, with the reason last logged for each. */
  readonly #unsettled = new Map<string, string | null>();

  constructor(private readonly deps: SessionStartsDeps) {}

  /** At the server's start, settles the starts a stopped server left. */
  async startup(): Promise<void> {
    await this.reconcile(this.deps.sessions.activeSessions().filter((session) => session.state === 'starting'));
  }

  /** Whether the session's start is one a harness has not settled yet. */
  unsettled(sessionId: string): boolean {
    return this.#unsettled.has(sessionId);
  }

  /** Asks the harnesses again about the starts not settled yet; null when none is. */
  retry(): Promise<Reconciled[]> | null {
    for (const id of this.#unsettled.keys()) {
      if (this.deps.sessions.session(id)?.state !== 'starting') {
        this.#unsettled.delete(id);
      }
    }

    return this.#unsettled.size === 0 ? null : this.reconcile(this.deps.sessions.activeSessions().filter((session) => session.state === 'starting' && this.#unsettled.has(session.id)));
  }

  /**
   * Settles sessions a stopped server left in flight through their harnesses: starting ones, and ended ones a read found running again. A starting one
   * its harness cannot tell about yet is asked about again by `retry`.
   */
  async reconcile(sessions: Session[]): Promise<Reconciled[]> {
    const results: Reconciled[] = [];
    // A session whose late start a stop ran for is not asked about, since a harness may hold it again as it answers (SessionLanes.readCheck).
    const checks = new Map(sessions.map((session) => [session.id, this.deps.lanes.readCheck(session.id)]));
    const askable = sessions.filter((session) => checks.get(session.id)!());
    // Every harness is asked before any answer is awaited, so each holds its ended sessions again within this call (HarnessKind.reconcile), and
    // each harness's answers apply as they come, not held back by a slower harness's.
    const asked = this.deps.harnesses.all().flatMap(([harness, kind]) => {
      const own = askable.filter((session) => session.harness === harness);

      return own.length === 0 ? [] : [kind.reconcile(own).then((answer) => this.#settle(answer, results, checks))];
    });

    await Promise.all(asked);
    return results;
  }

  /** Applies a harness's answers, leaving out a session whose read no longer applies (`checks`), as one a stop ran for since it was asked about. */
  #settle(answer: Reconciled[], results: Reconciled[], checks: ReadonlyMap<string, () => boolean>): void {
    for (const result of answer) {
      if (this.deps.stopped()) return;

      const session = this.deps.sessions.session(result.sessionId);

      if (session?.state !== 'starting') {
        this.#unsettled.delete(result.sessionId);
        continue;
      }

      // A stop ran for its late start since the read asked, so the read does not hold it as started; the stop and the start's answer end it.
      if (checks.get(session.id)?.() === false) {
        continue;
      }

      results.push(result);

      if ('pending' in result) {
        if (result.attention === true) this.deps.send({ type: 'session-start-pending', sessionId: result.sessionId, message: result.pending });
        if (this.#unsettled.get(result.sessionId) !== result.pending) {
          this.deps.log(`session ${result.sessionId} was starting when the previous server stopped, and it is not known yet whether the session started: ${result.pending}`, 'warn');
        }
        this.#unsettled.set(result.sessionId, result.pending);
        continue;
      }

      this.#unsettled.delete(result.sessionId);

      if ('failed' in result) {
        this.#failed(result.sessionId, result.failed);
      } else {
        this.deps.send({ type: 'session-started', sessionId: result.sessionId, ...result.started });
      }
    }
  }

  /**
   * Runs a start the flow decided in the session's lane, and sends what came of it. A start past its deadline is left unsettled, as one its harness
   * could not confirm, for the roster reads to settle.
   */
  async start(action: StartSession): Promise<void> {
    const failed = (message: string) => this.#failed(action.sessionId, message);

    // Volant Code never clones: a listed repository's folder must already hold its checkout.
    if (action.clone !== undefined && !(this.deps.hasCheckout ?? hasCheckout)(action.cwd)) {
      return failed(t('session.start.noClone.error', { repository: action.clone, folder: action.cwd }));
    }

    const harness = this.deps.harnesses.get(action.harness);

    // A work item stored with a harness no longer registered, as by another build, fails its start by name rather than in another harness.
    if (harness === undefined) {
      return failed(t('session.start.notHarness.error', { harness: action.harness }));
    }

    return this.deps.lanes.run(action.sessionId, 'start', (operation) => this.#start(action, harness, operation), (deadlineMs) => this.#late(action, deadlineMs));
  }

  async #start(action: StartSession, harness: HarnessKind, operation: LaneOperation): Promise<void> {
    const session = this.deps.sessions.session(action.sessionId);

    if (session === null) {
      this.deps.log(`session ${action.sessionId} was not started: its work item was deleted first`, 'warn');
      return;
    }

    // A stop the lane ran first, as one admitted ahead of the start, leaves no start to run.
    if (session.state !== 'starting' || (session.launchId ?? null) !== (action.launchId ?? null)) {
      this.deps.log(`session ${action.sessionId} was not started: it ${session.state === 'ended' ? 'ended' : 'changed'} first`, 'warn');
      return;
    }

    const missing = this.deps.checkFolder(action.cwd);

    // Checked before any harness makes a folder under it, such as the work item's artifacts folder, which would make the session's folder again.
    if (missing !== null) {
      return this.#failed(action.sessionId, missing);
    }

    // A manual start may be admitted while its harness is Checking; it runs only what the detection finds, so a harness still Checking after the
    // wait fails it. An unattended start, scheduled while its harness was Ready, fails when it no longer is; Retry queues it again.
    await this.deps.detection.settled(action.harness, SETTLE_MS);

    const status = this.deps.detection.status(action.harness);

    if (status === 'checking' || !startAllowed(status, action.unattended === undefined ? 'manual' : 'unattended')) {
      return this.#failed(action.sessionId, this.deps.detection.reason(action.harness) ?? t('session.start.failed.error'));
    }

    // Read while the row exists, since Delete during the start removes it.
    const target = harness.stopTarget(session);
    // A start that may have run resolves `pending` (HarnessKind.start), so a throw fails the start.
    let result: StartResult;

    try {
      result = await harness.start(action);
    } catch (error) {
      result = { error: t('session.start.failedWhy.error', { why: error instanceof Error ? error.message : String(error) }) };
    }

    const now = this.deps.sessions.session(action.sessionId);
    // A stop or release ran while it started past its deadline, as one that found no process yet, failed or has not answered. Reads leave the
    // session out until this start's work, the end of what it spawned included, and that stop have ended (SessionLanes.readCheck).
    const stopped = operation.stopped();

    // A later operation past the deadline, or a roster read's settling of the start, decided the session meanwhile, so what the start reports
    // changes nothing; what it started is ended when a stop ran for it or the session ended, and otherwise left to the roster reads.
    if (!operation.current() || (now !== null && now.state !== 'starting')) {
      if ('error' in result || (!stopped && now !== null && now.state !== 'ended')) {
        this.deps.log(`session ${action.sessionId}: the late result of its start was ignored`, 'warn');
        return;
      }

      return await this.#end(harness, target, action, result, now?.state === 'ended' || now === null ? 'finished starting after it ended' : 'finished starting after a stop reached it');
    }

    if ('error' in result) {
      if (result.missing === true) {
        void this.deps.detection.refresh(action.harness);
      }

      return this.#failed(action.sessionId, result.error);
    }

    // A start that may run but is not confirmed yet waits for `reconcile`, which a roster read asks again, never a retryable failure.
    const unconfirmed = 'unconfirmed' in result ? result.unconfirmed : result.pending;

    if (unconfirmed !== undefined && now !== null) {
      this.#unsettled.set(action.sessionId, null);
      this.deps.send({ type: 'session-start-unconfirmed', sessionId: action.sessionId, message: unconfirmed });
      return;
    }

    // Delete during a start removes the row while the session starts, so it is ended here.
    if (now === null) {
      return await this.#end(harness, target, action, result, 'started after its work item was deleted');
    }

    if ('unconfirmed' in result) {
      return;
    }

    this.deps.send({
      type: 'session-started',
      sessionId: action.sessionId,
      nativeSessionId: result.nativeSessionId,
      shortId: result.shortId,
      ...(result.startPrompt === undefined ? {} : { startPrompt: result.startPrompt }),
      ...(result.launchId === undefined ? {} : { launchId: result.launchId }),
    });
  }

  /** Fails a start and logs why, as an error, since its work item fails and needs the operator. */
  #failed(sessionId: string, message: string): void {
    this.deps.log(`session ${sessionId} did not start: ${message}`, 'error');
    this.deps.send({ type: 'session-start-failed', sessionId, message });
  }

  /**
   * Ends what a start started for a session that no longer wants it, by the stop target read before the start, under the launch the start ran
   * under, so it never ends a later launch.
   */
  #end(harness: HarnessKind, target: StopTarget | null, action: StartSession, started: { shortId?: string; launchId?: string }, why: string): Promise<void> {
    const ended = async (failure: StopFailure | null) => this.deps.log(`session ${action.sessionId} ${why}; ${failure === null ? 'ended it' : `ending it failed, so it may still be running: ${failure.error}`}`, 'warn');
    const launchId = started.launchId ?? action.launchId;

    if (target === null) {
      return ended({ error: 'its harness gives nothing to stop it by' });
    }

    const stop: StopSession = { type: 'stop-session', ...target, shortId: started.shortId ?? target.shortId, ...(launchId == null ? {} : { launchId }), reason: 'operator' };

    return harness.stop(stop, ended);
  }

  /** A start past its deadline may have run, so it stays starting, unsettled, for the roster reads to ask its harness about. */
  #late(action: StartSession, deadlineMs: number): void {
    const why = t('session.start.slow.error', { seconds: String(deadlineMs / 1000) });

    this.deps.log(`session ${action.sessionId}: ${why}`, 'warn');

    if (this.deps.sessions.session(action.sessionId)?.state === 'starting') {
      this.#unsettled.set(action.sessionId, null);
      this.deps.send({ type: 'session-start-unconfirmed', sessionId: action.sessionId, message: why });
    }
  }
}
