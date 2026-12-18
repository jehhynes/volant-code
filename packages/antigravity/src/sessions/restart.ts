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

/** Why a restart whose outcome the terminal host did not confirm answers without finishing; the next roster read settles it. */
const UNKNOWN = 'Volant Code could not tell how the restart went; it settles it once the terminal host answers.';
const START_AGAIN = 'Send a message or Resume to start the session.';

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
 * Restarts a held Antigravity session on the model and effort its record names, the one way Volant Code switches them in a terminal session:
 * `agy`'s own `/model` also rewrites the operator's default model in its `settings.json` (AG31), while a resume with `--model` runs the variant
 * for that process alone (AG25). A structured session restarts only to enter or leave Bypass permissions, whose flag holds for the whole `agy acp`
 * process; its resume opens the same conversation with `session/resume`. At a quiet point the old process is ended under its own launch and the conversation resumed under the new one; the record
 * holds the restart from its start, so a server stopped meanwhile settles it at its next read and never starts a process.
 */
export class AgyRestart {
  readonly #running = new Set<string>();

  constructor(private readonly ports: AgyRestartPorts) {}

  async switchMode(action: SwitchAction, settle: Settle, operation: SessionOperation): Promise<{ error: string; background?: true } | null> {
    if (this.#running.has(action.sessionId)) return { error: 'The session is restarting.' };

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

    if (session === null || record === null) return { error: 'Volant Code does not hold this session in its terminal host, so it cannot restart it.' };
    const to = record.structured === true ? 'structured' : 'terminal';

    if (action.to !== to) return { error: 'Start a new session to change between structured and terminal mode.' };
    if (record.restarting !== undefined || session.launchId !== action.launchId || session.nativeSessionId === null) return { error: 'The session changed; try again.' };

    const found = await this.ports.holder(false);

    if (!('holder' in found)) return { error: 'error' in found ? found.error : 'The terminal host is not running.' };

    const holder = found.holder;
    const live = await runsUnder(holder, session.id, action.launchId);

    if (live !== true) return { error: live === null ? 'The terminal host did not answer.' : 'The session has ended; send a message or Resume to start it first.' };

    const quiet = await this.#quiet(session, action, to === 'structured');

    if (quiet !== null) return quiet;
    if (!operation.current()) return { error: 'The switch was cancelled.' };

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

    if (still === null) return { error: `${UNKNOWN} ${killed ?? ''}`.trim() };
    if (still) return fail(`The previous process still runs. ${killed ?? 'its process did not exit.'}`, false);

    // Read again: the server recorded the new model and effort once the restart began, which the resume launches.
    const now = this.ports.session(session.id);
    const launch = now === null ? null : this.ports.launch(now);

    if (now === null || launch === null || now.launchId !== from || !operation.current()) return fail(`The switch was cancelled. ${START_AGAIN}`);

    const resumed = await this.ports.runner.resumeHeld(now, action.permissionMode ?? launch.permissionMode, launch.label, action.nextLaunchId, launch.contract);

    if ('error' in resumed) return fail(`The session did not resume. ${resumed.error} ${START_AGAIN}`);
    // The terminal host may run the new process without having said so: the record keeps the restart for the next read to settle.
    if (resumed.unconfirmed !== undefined) return { error: `${UNKNOWN} ${resumed.unconfirmed}` };

    // Stop, Delete or the lane's deadline took the switch while it spawned: the new process ends under its own launch.
    if (!operation.current()) {
      await holder.kill(session.id, action.nextLaunchId).catch(() => undefined);
      return fail(`The switch was cancelled. ${START_AGAIN}`);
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

    if (observed?.state === 'waiting') return { error: 'Antigravity shows a prompt; answer it first.' };
    if (observed?.state === 'running' && observed.detail === null && !action.interruptsTurn) return { error: 'A turn runs.' };
    if (observed?.state === 'running' && observed.detail !== null && !action.endsBackgroundWork) return { error: `${observed.detail}; switching ends it.`, background: true };
    if (structured) return null;

    const shot = await this.ports.screen(session.id).catch(() => null);

    if (shot === null) return { error: "Volant Code could not read the session's terminal; try again." };
    const screen = readScreen((await screenLines(shot)).drawn);

    // Read again now, as the observer's screen can be a second old.
    if (screen.waits !== null) return { error: 'Antigravity shows a prompt; answer it first.' };
    if (screen.turn && !action.interruptsTurn) return { error: 'A turn runs.' };
    if (screen.draft !== '') return { error: "The terminal's input box holds a draft; send or clear it in the Console first." };
    if (shot.keyAt !== null && this.ports.now() - shot.keyAt < INPUT_SETTLE_MS) return { error: 'Someone typed in its console within the last minute.' };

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
      else if (entry?.owner?.launch === from) step({ ...base, step: 'failed', error: 'The restart was interrupted. The previous process still runs.', harnessRecord: settled });
      else step({ ...base, step: 'failed', error: `The restart was interrupted before the session resumed. ${START_AGAIN}`, ended: true, harnessRecord: settled });

      this.ports.log(`session ${session.id}: settled a restart a stopped server left`, 'warn');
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
