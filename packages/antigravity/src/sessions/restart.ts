import { t } from '@volant/shared/language/serverTexts';
import { INPUT_SETTLE_MS } from '@volant/core/sessions/heldStop';
import { screenLines } from '@volant/core/terminal/screenLines';
import type { HarnessEvent, ResumeLaunch, SessionOperation, SwitchAction, SwitchStep } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { HolderAccess, HolderLookup } from '@volant/holder';
import { ANTIGRAVITY_ID } from '../models.js';
import { readScreen } from '../terminal/screen.js';
import { agyOf, agyRecord } from '../view.js';
import type { AgyObserver } from './observer.js';
import type { AgyRunner } from './runner.js';

export interface AgyRestartPorts {
  session(id: string): Session | null;
  holder(start: boolean): Promise<HolderLookup>;
  runner: Pick<AgyRunner, 'resumeHeld'>;
  /** The session's screen, with when a terminal attached to it last typed a key (the server's own typing never sets it); null when not shown. */
  screen(sessionId: string): Promise<{ data: string; cols: number; rows: number; keyAt: number | null } | null>;
  observer: Pick<AgyObserver, 'state'>;
  /** What a resume of the session starts with; null when no work item holds it. */
  launch(session: Session): ResumeLaunch | null;
  /** Tells the flow a step a recovery settles. */
  send(event: Extract<HarnessEvent, { type: 'mode-switch' }>): void;
  now(): number;
  log(line: string, level?: 'warn'): void;
}

type Settle = (step: SwitchStep) => Promise<string | null>;

/**
 * Restarts a held Antigravity session to enter or leave Bypass permissions, whose flag holds for the whole process, on the model and effort its
 * record names, which a resume passes as `--model` (AG25); a structured session's resume opens the same conversation with `session/resume`. At a
 * quiet point the old process is ended under its own launch and the conversation resumed under the new one; the record holds the restart from
 * its start, so a server stopped meanwhile settles it at its next read and never starts a process.
 */
export class AgyRestart {
  readonly #running = new Set<string>();

  constructor(private readonly ports: AgyRestartPorts) {}

  async switchMode(action: SwitchAction, settle: Settle, operation: SessionOperation): Promise<{ error: string; background?: true } | null> {
    if (this.#running.has(action.sessionId)) return { error: t('harness.restarting.note') };

    this.#running.add(action.sessionId);

    try {
      return await this.#restart(action, settle, operation);
    } finally {
      this.#running.delete(action.sessionId);
    }
  }

  async #restart(action: SwitchAction, settle: Settle, operation: SessionOperation): Promise<{ error: string; background?: true } | null> {
    const session = this.ports.session(action.sessionId);
    const record = session === null ? null : agyOf(session, ANTIGRAVITY_ID);

    if (session === null || record === null) return { error: t('harness.notHeldRestart.error') };
    const to = record.structured === true ? 'structured' : 'terminal';

    if (action.to !== to) return { error: t('harness.newSessionForMode.error') };
    if (record.restarting !== undefined || session.launchId !== action.launchId || session.nativeSessionId === null) return { error: t('harness.sessionChangedRetry.error') };

    const found = await this.ports.holder(false);

    if (!('holder' in found)) return { error: 'error' in found ? found.error : t('harness.hostNotRunning.error') };

    const holder = found.holder;
    const live = await runsUnder(holder, session.id, action.launchId);

    if (live !== true) return { error: live === null ? t('harness.hostNoAnswer.error') : t('harness.endedSendFirst.error') };

    const quiet = await this.#quiet(session, action, to === 'structured');

    if (quiet !== null) return quiet;
    if (!operation.current()) return { error: t('harness.switchCanceled.error') };

    const from = action.launchId;
    const structured = to === 'structured';
    const begun = agyRecord({ from, next: action.nextLaunchId, permissionMode: action.permissionMode }, structured);
    const refused = await settle({ step: 'begun', to, expectedLaunch: from, previousRecord: session.harnessRecord ?? null, harnessRecord: begun });

    if (refused !== null) return { error: refused };

    const fail = async (error: string, ended = true): Promise<{ error: string }> => {
      await settle({ step: 'failed', to, expectedLaunch: from, previousRecord: begun, error, ...(ended ? { ended: true as const } : {}), harnessRecord: agyRecord(undefined, structured) });
      return { error };
    };

    const killed = await holder.kill(session.id, from).then(
      () => null,
      (error: Error) => error.message,
    );
    const still = await runsUnder(holder, session.id, from);

    if (still === null) return { error: `${t('antigravity.restartUnknown.error')} ${killed ?? ''}`.trim() };
    if (still) return fail(t('antigravity.oldProcessRuns.error', { why: killed ?? t('antigravity.processNotExited.error') }), false);

    // Read again: the server recorded the new model and effort once the restart began, which the resume launches.
    const now = this.ports.session(session.id);
    const launch = now === null ? null : this.ports.launch(now);

    if (now === null || launch === null || now.launchId !== from || !operation.current()) return fail(`${t('harness.switchCanceled.error')} ${t('harness.sendToStart.note')}`);

    const resumed = await this.ports.runner.resumeHeld(now, action.permissionMode ?? launch.permissionMode, launch.label, action.nextLaunchId, launch.contract);

    if ('error' in resumed) return fail(`${t('antigravity.resumeFailed.error', { why: resumed.error })} ${t('harness.sendToStart.note')}`);
    // The terminal host may run the new process without having said so: the record keeps the restart for the next read to settle.
    if (resumed.unconfirmed !== undefined) return { error: `${t('antigravity.restartUnknown.error')} ${resumed.unconfirmed}` };

    // Stop, Delete or the lane's deadline took the switch while it spawned: the new process ends under its own launch.
    if (!operation.current()) {
      await holder.kill(session.id, action.nextLaunchId).catch(() => undefined);
      return fail(`${t('harness.switchCanceled.error')} ${t('harness.sendToStart.note')}`);
    }

    const done = await settle({ step: 'done', permissionMode: action.permissionMode, to, expectedLaunch: from, previousRecord: begun, launchId: action.nextLaunchId, harnessRecord: agyRecord(undefined, structured), restart: true });

    if (done !== null) {
      await holder.kill(session.id, action.nextLaunchId).catch(() => undefined);
      return { error: done };
    }

    return null;
  }

  /**
   * The quiet point: no prompt open, no console typing in the last minute, and no turn or background work but what the operator agreed to end. A
   * structured session has no screen; its ACP connection gives its state.
   */
  async #quiet(session: Session, action: SwitchAction, structured: boolean): Promise<{ error: string; background?: true } | null> {
    const observed = (await this.ports.observer.state(session))?.observed ?? null;

    if (observed?.state === 'waiting') return { error: t('antigravity.promptFirst.error') };
    if (observed?.state === 'running' && observed.detail === null) return { error: t('harness.turnRuns.error') };
    if (observed?.state === 'running' && observed.detail !== null && !action.endsBackgroundWork) return { error: t('antigravity.switchEnds.note', { work: observed.detail }), background: true };
    if (structured) return null;

    const shot = await this.ports.screen(session.id).catch(() => null);

    if (shot === null) return { error: t('harness.terminalUnread.error') };
    const screen = readScreen((await screenLines(shot)).drawn);

    // Read again now, as the observer's screen can be a second old.
    if (screen.waits !== null) return { error: t('antigravity.promptFirst.error') };
    if (screen.turn) return { error: t('harness.turnRuns.error') };
    if (screen.draft !== '') return { error: t('harness.draftFirst.error') };
    if (shot.keyAt !== null && this.ports.now() - shot.keyAt < INPUT_SETTLE_MS) return { error: t('harness.typedLately.error') };

    return null;
  }

  /**
   * Settles each restart a stopped server left in a session's record, never starting a process: the old process still running keeps the
   * session on it; the new one running completes the restart; with neither, the session has ended. A holder it cannot read waits for the next read.
   */
  async recover(sessions: readonly Session[]): Promise<void> {
    const left = sessions.filter((one) => agyOf(one, ANTIGRAVITY_ID)?.restarting !== undefined && !this.#running.has(one.id));

    if (left.length === 0) return;

    const found = await this.ports.holder(false);
    const entries = 'holder' in found ? await found.holder.list().catch(() => null) : 'gone' in found ? [] : null;

    if (entries === null) return;

    for (const session of left) {
      const record = agyOf(session, ANTIGRAVITY_ID)!;
      const { from, next, permissionMode } = record.restarting!;
      const structured = record.structured === true;
      const entry = entries.find((one) => one.session === session.id && one.exitedAt === null);
      const base = { to: structured ? ('structured' as const) : ('terminal' as const), expectedLaunch: from, previousRecord: session.harnessRecord ?? null };
      const step = (one: SwitchStep) => this.ports.send({ type: 'mode-switch', sessionId: session.id, step: one });

      if (entry?.starting === true) continue;

      const settled = agyRecord(undefined, structured);

      if (entry?.owner?.launch === next) step({ ...base, step: 'done', permissionMode, launchId: next, harnessRecord: settled, restart: true });
      else if (entry?.owner?.launch === from) step({ ...base, step: 'failed', error: t('antigravity.restartInterrupted.error'), harnessRecord: settled });
      else step({ ...base, step: 'failed', error: `${t('antigravity.interruptedBefore.error')} ${t('harness.sendToStart.note')}`, ended: true, harnessRecord: settled });

      this.ports.log(`session ${session.id}: found the result of a restart that the previous server had begun`, 'warn');
    }
  }
}

/** Whether the holder runs the session under `launch`; null when it cannot tell. */
async function runsUnder(holder: HolderAccess, sessionId: string, launch: string): Promise<boolean | null> {
  try {
    return (await holder.list()).some((one) => one.session === sessionId && one.exitedAt === null && one.owner?.launch === launch);
  } catch {
    return null;
  }
}
