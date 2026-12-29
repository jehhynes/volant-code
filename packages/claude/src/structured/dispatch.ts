import { t } from '@volant/shared/language/serverTexts';
import type { IdentityChange, MarkerReading, ObservedSession, Reconciled, SessionRunner, SessionTarget, StartAction, StartResult, StopFailure, StopReason } from '@volant/domain/contract/harness';
import type { PermissionMode, Session } from '@volant/domain/model';
import { heldOf, isStructured } from '../sessions/record.js';
import type { StructuredInput } from './input.js';
import type { StructuredSessions } from './live.js';
import type { StructuredRunner } from './runner.js';

/**
 * Claude's held sessions in either mode: each call goes to the terminal runner or the structured one by the session's record, which both share
 * the holder, the launch and the leftovers check of. Roster reads also follow each live structured launch not followed yet, as after a restart.
 */
export class ClaudeRunner implements SessionRunner {
  constructor(
    private readonly terminal: SessionRunner,
    private readonly structured: { runner: StructuredRunner; sessions: StructuredSessions; input: StructuredInput },
    private readonly session: (id: string) => Session | null,
    /** Settles the switches a stopped server left in sessions' records. */
    private readonly recover: (sessions: readonly Session[]) => Promise<void> = async () => {},
    /** Whether a switch of this server runs for the session. */
    private readonly switching: (sessionId: string) => boolean = () => false,
    /** The model and effort the session's transcript shows its latest turn ran on. */
    private readonly ran: (cwd: string, nativeSessionId: string) => { model: string | null; effort: string | null } = () => ({ model: null, effort: null }),
  ) {}

  start(action: StartAction): Promise<StartResult> {
    return heldOf(action)?.mode === 'structured' ? this.structured.runner.start(action) : this.terminal.start(action);
  }

  async observe(sessions: Session[]): Promise<{ sessions: ObservedSession[]; identities?: IdentityChange[]; gone?: true; idle?: string[]; idleSince?: Record<string, number>; unobserved?: string[] } | { error: string }> {
    await this.recover(sessions);

    const read = await this.terminal.observe(sessions);

    if ('error' in read || read.gone === true) {
      return read;
    }

    // A switch that began during the read decides its session: the read may have found neither leg running.
    const switching = (id: string) => this.switching(id) || heldOf(this.session(id) ?? { harness: '', harnessRecord: null })?.switching !== undefined;
    const left = new Set(sessions.filter((session) => switching(session.id)).map((session) => session.id));
    const kept = read.sessions.filter((entry) => !left.has(entry.sessionId));
    // Each live structured session's launch the holder runs, followed from its kept lines with a reattach `initialize` (D1).
    const live = new Set(kept.map((one) => one.sessionId));

    await this.structured.sessions.reattach(sessions.filter((session) => live.has(session.id)));

    return {
      ...read,
      // A structured session's state is its stream's, which also settles one its start or resume left to this read.
      sessions: kept.map((entry) => {
        const session = sessions.find((one) => one.id === entry.sessionId);
        const streamed = session === undefined || !isStructured(session) ? null : this.structured.sessions.stateOf(session.id, session.launchId ?? null);

        return streamed === null ? entry : { ...entry, ...streamed };
      }),
      idle: (read.idle ?? []).filter((id) => !left.has(id)),
      unobserved: [...new Set([...(read.unobserved ?? []), ...left])],
    };
  }
  markers(sessions: Session[]): Map<string, MarkerReading> {
    return this.terminal.markers(sessions.filter((session) => !isStructured(session)));
  }

  /**
   * A structured session's pipe stamps say nothing of typed input or a turn, since Volant Code's own `initialize` writes them: its activity is
   * its attached terminals and its turn end (`stateAt`) as its last output, and its stream gives its quiet point.
   */
  async heldActivity(sessionId: string): Promise<{ clients: number; lastInputAt: number | null; lastOutputAt?: number | null } | { error: string }> {
    const activity = (await this.terminal.heldActivity?.(sessionId)) ?? { clients: 0, lastInputAt: null };
    const session = this.session(sessionId);

    return 'error' in activity || session === null || !isStructured(session) ? activity : { clients: activity.clients, lastInputAt: null, lastOutputAt: session.stateAt };
  }

  resumeHeld(
    recorded: Pick<Session, 'id' | 'kind' | 'harness' | 'nativeSessionId' | 'cwd' | 'workItemId' | 'harnessRecord' | 'effort' | 'launched' | 'launchId'>,
    permissionMode: PermissionMode,
    label: string,
    launch: string | undefined,
    contract: string,
    fresh?: { name: string },
  ): Promise<{ launchId: string; unconfirmed?: string } | { error: string }> {
    // A session an older build started on Claude's own model records none: it resumes on the model and effort its transcript shows it ran,
    // an effort switched since kept, since a resume with no flags starts on whatever Claude's settings name now.
    const ran = recorded.launched == null && recorded.nativeSessionId !== null ? this.ran(recorded.cwd, recorded.nativeSessionId) : null;
    const session = ran === null ? recorded : { ...recorded, launched: ran.model, effort: recorded.effort ?? ran.effort };

    if (isStructured(session)) {
      return this.structured.runner.resumeHeld(session, permissionMode, label, launch ?? this.newLaunchId(), contract, fresh);
    }

    return this.terminal.resumeHeld?.(session, permissionMode, label, launch, contract, fresh) ?? Promise.resolve({ error: t('harness.noResume.error') });
  }

  newLaunchId(): string {
    return this.terminal.newLaunchId?.() ?? crypto.randomUUID();
  }

  leftovers(tree: Array<{ pid: number; created: string }>): Promise<Array<{ pid: number; created: string }> | { error: string }> {
    return this.terminal.leftovers?.(tree) ?? Promise.resolve([]);
  }

  /** A structured leg's running turn and queued messages are interrupted with `cancel_queued` before its process ends (§6 Stop). */
  async stop(target: SessionTarget, reason: StopReason): Promise<StopFailure | null> {
    const session = this.session(target.sessionId);

    if (target.lastTree === undefined && target.launchId != null && session !== null && isStructured(session)) {
      await this.structured.input.beforeStop(target.sessionId, target.launchId);
    }

    return this.terminal.stop(target, reason);
  }

  async reconcile(sessions: Session[]): Promise<Reconciled[]> {
    const structured = sessions.filter(isStructured);
    const terminal = sessions.filter((session) => !isStructured(session));

    return [...(terminal.length === 0 ? [] : await this.terminal.reconcile(terminal)), ...(await Promise.all(structured.map((session) => this.structured.runner.reconcile(session))))];
  }

  installHooks(): Promise<string | null> {
    return this.terminal.installHooks();
  }
}
