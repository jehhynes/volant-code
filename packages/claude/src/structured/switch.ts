import { backgroundWords } from './input.js';
import { t } from '@volant/shared/language/serverTexts';
import type { PlainKey } from '@volant/shared/language/texts';
import type { MarkerReading, HarnessEvent, ResumeLaunch, SessionOperation, SwitchAction, SwitchStep } from '@volant/domain/contract/harness';
import { backgroundCounts } from '@volant/domain/list/group';
import type { HarnessRecord, Session, SessionMode } from '@volant/domain/model';
import type { HolderAccess, HolderLookup, SessionEntry } from '@volant/holder';
import type { SessionRunner } from '@volant/domain/contract/harness';
import { INPUT_SETTLE_MS } from '@volant/core/sessions/heldStop';
import { START_PROMPT_MS, showsStartPrompt } from '../sessions/codeMode.js';
import { heldOf, heldRecord, withRecord } from '../sessions/record.js';
import type { HeldRecord } from '../sessions/record.js';
import { START_PROMPT } from '../view.js';
import { initializeAnswer } from './stream.js';
import type { StructuredSessions } from './live.js';
import type { Roster } from './runner.js';

/** How long a switch waits for the new terminal leg to run, past its spawn, before it reads the holder once more. */
const RUNNING_MS = 30_000;
const POLL_MS = 500;

const WORDS: Record<SessionMode, PlainKey> = { terminal: 'claude.switch.terminal.label', structured: 'claude.switch.structured.label' };

export interface ClaudeSwitchPorts {
  session(id: string): Session | null;
  holder(start: boolean): Promise<HolderLookup>;
  sessions: StructuredSessions;
  /** Both modes' runner: resumes a leg in the record's mode, checks leftovers and reads markers and terminal input. */
  runner: Pick<SessionRunner, 'resumeHeld' | 'leftovers' | 'markers' | 'heldActivity'>;
  /** What a resume of the session starts with; null when no work item holds it. */
  launch(session: Session): ResumeLaunch | null;
  roster: Roster;
  /** Tells the flow a step a recovery settles. */
  send(event: Extract<HarnessEvent, { type: 'mode-switch' }>): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string, level?: 'warn'): void;
}

type Settle = (step: SwitchStep) => Promise<string | null>;

/**
 * Switches a Claude session between its terminal and structured legs, or restarts it in its own mode so a resume takes the model and effort its
 * record names, at an observed quiet point (§10): a durable sequence of steps, each stored
 * with the record and launch by the flow only while the session is still on the switch's old launch and record (G-S). The old leg is ended
 * under its own launch, its process tree is checked for leftovers, and the other mode's leg resumes under the switch's new launch. A restarted
 * server's recovery settles a switch it finds in the record and never starts a process.
 */
export class ClaudeSwitch {
  /** Sessions whose switch an operation of this server runs, which recovery leaves alone. */
  readonly #running = new Set<string>();

  constructor(private readonly ports: ClaudeSwitchPorts) {}

  /** Whether a switch of this server runs for the session. */
  running(sessionId: string): boolean {
    return this.#running.has(sessionId);
  }

  async switchMode(action: SwitchAction, settle: Settle, operation: SessionOperation): Promise<{ error: string; background?: true } | null> {
    if (this.#running.has(action.sessionId)) {
      return { error: t('claude.switching.note') };
    }

    this.#running.add(action.sessionId);

    try {
      return await this.#switch(action, settle, operation);
    } finally {
      this.#running.delete(action.sessionId);
    }
  }

  async #switch(action: SwitchAction, settle: Settle, operation: SessionOperation): Promise<{ error: string; background?: true } | null> {
    const session = this.ports.session(action.sessionId);
    const record = session === null ? null : heldOf(session);

    if (session === null || record === null) {
      return { error: session === null ? t('harness.noSession.error', { id: String(action.sessionId) }) : t('harness.notHeld.note') };
    }

    if (record.switching !== undefined || session.launchId !== action.launchId || session.launchId == null || session.nativeSessionId === null) {
      return { error: t('harness.sessionChangedRetry.error') };
    }

    const found = await this.ports.holder(false);

    if (!('holder' in found)) {
      return { error: 'error' in found ? found.error : t('harness.hostNotRunning.error') };
    }

    const holder = found.holder;

    if (action.to === 'structured' && !holder.pipes()) {
      return { error: t('claude.noPipes.error') };
    }

    let entry: SessionEntry | undefined;

    try {
      entry = (await holder.list()).find((one) => one.session === session.id && one.exitedAt === null);
    } catch (error) {
      return { error: (error as Error).message };
    }

    if (entry === undefined) {
      return { error: t('harness.endedSendFirst.error') };
    }

    const quiet = record.mode === 'structured' ? await this.#structuredQuiet(session, action) : await this.#terminalQuiet(session, action);

    if (quiet !== null) {
      return quiet;
    }

    // Other Claude processes on the session's ID: the leg's own process is the holder's tree (§10.3).
    const own = new Set([entry.pid, ...(entry.tree ?? []).map((member) => member.pid), ...[this.ports.sessions.live(session.id)?.reader.pid ?? null].filter((pid): pid is number => pid !== null)]);
    const roster = await this.ports.roster().catch((error: Error) => ({ error: error.message }));

    if (!Array.isArray(roster)) {
      return { error: t('claude.rosterUnread.error', { why: roster.error }) };
    }

    const other = roster.find((one) => one.sessionId === session.nativeSessionId && (one.pid === undefined || !own.has(one.pid)));

    if (other !== undefined) {
      return { error: other.pid === undefined ? t('claude.otherProcess.error') : t('claude.otherProcessPid.error', { pid: String(other.pid) }) };
    }

    // A turn or console input may have begun while the roster was read: the quiet point is checked again right before the old leg ends.
    const still = record.mode === 'structured' ? await this.#structuredQuiet(session, action) : await this.#terminalQuiet(session, action);

    if (still !== null) {
      return still;
    }

    if (!operation.current()) {
      return { error: t('harness.switchCanceled.error') };
    }

    const from = action.launchId;
    const tree = entry.tree ?? (entry.pid > 0 ? [{ pid: entry.pid, created: '' }] : []);
    const begun = withRecord(record, { switching: { to: action.to, from, next: action.nextLaunchId, phase: 'ending', tree, permissionMode: action.permissionMode } });
    const refusedBegin = await settle({ step: 'begun', to: action.to, expectedLaunch: from, previousRecord: session.harnessRecord ?? null, harnessRecord: begun });

    if (refusedBegin !== null) {
      return { error: refusedBegin };
    }

    // The old leg's exit is expected; its stream says nothing more to the flow.
    this.ports.sessions.expectExit(session.id, from);
    this.ports.sessions.drop(session.id);

    const ended = await this.#endOld(holder, session.id, from);

    if ('live' in ended) {
      const still = withRecord(record, { switching: undefined });

      await settle({ step: 'failed', to: action.to, expectedLaunch: from, previousRecord: begun, error: t('claude.switch.interruptedWhy.error', { to: t(WORDS[action.to]), from: t(WORDS[record.mode]), why: ended.live }), harnessRecord: still });
      return { error: t('claude.switch.stillRuns.error', { from: t(WORDS[record.mode]), why: ended.live }) };
    }

    // Whether the old leg ended is unknown: the switch stays in its record, and the next roster read's recovery settles it (G-S).
    if ('unknown' in ended) {
      return { error: `${t('claude.switch.unknown.error')} ${ended.unknown}` };
    }

    return this.#startNew(session, record, begun, action, settle, operation);
  }

  /** Ends the old leg under its own launch: whether it exited, still runs, or the holder cannot tell. */
  async #endOld(holder: HolderAccess, sessionId: string, launch: string): Promise<{ ended: true } | { live: string } | { unknown: string }> {
    let failure: string | null = null;

    try {
      await holder.kill(sessionId, launch);
    } catch (error) {
      failure = (error as Error).message;
    }

    const live = await this.#runsUnder(holder, sessionId, launch);

    return live === false ? { ended: true } : live === null ? { unknown: failure ?? t('harness.hostNoAnswer.error') } : { live: failure ?? t('claude.processNotExited.error') };
  }

  /** Whether the holder runs the session under `launch` now; null when it cannot tell. */
  async #runsUnder(holder: HolderAccess, sessionId: string, launch: string): Promise<boolean | null> {
    try {
      return (await holder.list()).some((one) => one.session === sessionId && one.exitedAt === null && one.owner?.launch === launch);
    } catch {
      return null;
    }
  }

  /** After the old leg's exit: leftovers, then the other mode's leg under the switch's new launch, and `done` once the holder runs it. */
  async #startNew(session: Session, record: HeldRecord, begun: HarnessRecord, action: SwitchAction, settle: Settle, operation: SessionOperation): Promise<{ error: string } | null> {
    const from = action.launchId;
    const switching = heldOf({ harness: 'claude', harnessRecord: begun })!.switching!;
    const starting = withRecord(record, { switching: { ...switching, phase: 'starting' } });
    const refusedEnd = await settle({ step: 'ended-old', to: action.to, expectedLaunch: from, previousRecord: begun, harnessRecord: starting });

    if (refusedEnd !== null) {
      return { error: refusedEnd };
    }

    const fail = async (error: string): Promise<{ error: string }> => {
      await settle({ step: 'failed', to: action.to, expectedLaunch: from, previousRecord: starting, error, ended: true, harnessRecord: heldRecord(record.codeMode, action.to) });
      return { error };
    };
    const left = await this.ports.runner.leftovers?.(switching.tree);

    if (left !== undefined && (!Array.isArray(left) || left.length > 0)) {
      return fail(Array.isArray(left) ? t('claude.leftovers.error', { pids: left.map((one) => one.pid).join(', ') }) : left.error);
    }

    // Read again: a restart recorded its model and effort once it began, which a fresh start of a promptless session takes from the launch.
    const now = this.ports.session(session.id);
    const launch = now === null ? null : this.ports.launch(now);

    if (launch === null || now === null || now.launchId !== from || !operation.current()) {
      return fail(t('claude.switch.canceled.error', { to: t(WORDS[action.to]) }));
    }

    const target = { ...now, harnessRecord: heldRecord(record.codeMode, action.to) };
    const resumed =
      (await this.ports.runner.resumeHeld?.(target, action.permissionMode ?? launch.permissionMode, launch.label, action.nextLaunchId, launch.contract, now.promptless === true ? { name: launch.name } : undefined)) ??
      ({ error: t('harness.noResume.error') } as const);

    if ('error' in resumed) {
      return fail(t('claude.switch.failedWhy.error', { to: t(WORDS[action.to]), why: resumed.error }));
    }

    const found = await this.ports.holder(false);
    const holder = 'holder' in found ? found.holder : null;

    // Stop, Delete or the lane's deadline took the switch while it spawned: the new leg is ended under its own launch.
    if (!operation.current()) {
      await holder?.kill(session.id, action.nextLaunchId).catch(() => undefined);
      return fail(t('claude.switch.canceled.error', { to: t(WORDS[action.to]) }));
    }

    const running = holder === null ? null : await this.#runs(holder, session.id, action.nextLaunchId);

    // Unknown: the switch stays in its record for recovery, which completes it once the holder lists the new leg running (G-S).
    if (running === null) {
      return { error: `${t('claude.switch.unknown.error')} ${t('claude.switch.noConfirm.error')}` };
    }

    if (!running) {
      return fail(t('claude.switch.failed.error', { to: t(WORDS[action.to]) }));
    }

    // A terminal leg is ready at its own launch's first marker; one that shows a prompt first, such as folder trust, waits on it, as a start does.
    const start = action.to === 'terminal' ? await this.#startOf(holder!, { ...now, launchId: action.nextLaunchId, harnessRecord: target.harnessRecord }, operation) : 'ready';

    // Stop, Delete or the deadline may have taken the switch while the holder was read.
    if (!operation.current()) {
      await holder!.kill(session.id, action.nextLaunchId).catch(() => undefined);
      return fail(t('claude.switch.canceled.error', { to: t(WORDS[action.to]) }));
    }

    if (start === 'unknown') {
      return { error: `${t('claude.switch.unknown.error')} ${t('claude.switch.noAnswerStarting.error')}` };
    }

    if (start === 'gone') {
      return fail(t('claude.switch.exited.error', { to: t(WORDS[action.to]) }));
    }

    const startPrompt = start === 'prompt';

    const refusedDone = await settle({ step: 'done', permissionMode: switching.permissionMode, to: action.to, expectedLaunch: from, previousRecord: starting, launchId: action.nextLaunchId, harnessRecord: heldRecord(record.codeMode, action.to), ...(startPrompt ? { startPrompt: START_PROMPT } : {}), ...(record.mode === action.to ? { restart: true as const } : {}) });

    if (refusedDone !== null) {
      await holder!.kill(session.id, action.nextLaunchId).catch(() => undefined);
      return { error: refusedDone };
    }

    const live = this.ports.sessions.live(session.id);

    if (live !== undefined) {
      this.ports.sessions.changed(live);
    }

    return null;
  }

  /**
   * How the new terminal leg starts, as `CodeModeRunner`'s start check reads it: `ready` at its launch's first marker, `prompt` while its screen
   * shows a prompt, such as folder trust, `gone` once it exited, `unknown` when the holder cannot be read. With neither a marker nor a prompt
   * past the start-prompt wait, or once the switch was canceled, it is `ready`, since only a prompt on screen says it waits; without
   * `operation`, recovery's single look, the same holds at once.
   */
  async #startOf(holder: HolderAccess, leg: Session, operation: SessionOperation | null): Promise<'ready' | 'prompt' | 'gone' | 'unknown'> {
    const until = this.ports.now() + START_PROMPT_MS;

    for (;;) {
      if (leg.nativeSessionId !== null && this.ports.runner.markers([leg]).has(leg.nativeSessionId)) {
        return 'ready';
      }

      let screen: string;

      try {
        const entry = (await holder.list()).find((one) => one.session === leg.id && one.exitedAt === null && one.owner?.launch === leg.launchId);

        if (entry === undefined) {
          return 'gone';
        }

        screen = (await holder.screen(leg.id)).text;
      } catch {
        return 'unknown';
      }

      if (showsStartPrompt(screen)) {
        return 'prompt';
      }

      if (operation === null || !operation.current() || this.ports.now() >= until) {
        return 'ready';
      }

      await this.ports.sleep(POLL_MS);
    }
  }

  /** Waits until the holder runs the new leg (not `starting`); false once it exited, null when the holder cannot tell. */
  async #runs(holder: HolderAccess, sessionId: string, launch: string): Promise<boolean | null> {
    const until = this.ports.now() + RUNNING_MS;

    for (;;) {
      let entry: SessionEntry | undefined;

      try {
        entry = (await holder.list()).find((one) => one.session === sessionId && one.exitedAt === null && one.owner?.launch === launch);
      } catch {
        return null;
      }

      if (entry === undefined) {
        return false;
      }

      if (!entry.starting) {
        return true;
      }

      if (this.ports.now() >= until) {
        return null;
      }

      await this.ports.sleep(POLL_MS);
    }
  }

  /**
   * Out of structured (§10.1): the stream shows no turn, request, queued message or unsettled interrupt, with no lines missed, and a fresh
   * `initialize` shows `idle`, nothing pending and no background work, less the turn and the background work the operator agreed to end.
   */
  async #structuredQuiet(session: Session, action: SwitchAction): Promise<{ error: string; background?: true } | null> {
    const live = this.ports.sessions.live(session.id);

    if (live === undefined || live.launch !== session.launchId || live.tail === null) {
      return { error: t('claude.notFollowedYet.error') };
    }

    const busy = live.reader.busy();

    if (busy !== null) {
      return { error: busy };
    }

    let envelope: Record<string, unknown>;

    try {
      envelope = await this.ports.sessions.control(live, { subtype: 'initialize' });
    } catch (error) {
      return { error: (error as Error).message };
    }

    const work = initializeAnswer(envelope);

    if (work === null) {
      return { error: t('claude.stateUnknownRetry.error') };
    }

    if (work.state !== 'idle' || work.pending.length > 0) {
      return { error: t('harness.turnRuns.error') };
    }

    if ((work.background > 0 || work.crons > 0) && !action.endsBackgroundWork) {
      return { error: switchEnds(work.background, work.crons), background: true };
    }

    return null;
  }

  /**
   * Out of the terminal (§10.1): the session's marker shows a turn end, no console typed in the last minute, and no background work its Stop
   * marker listed, less the turn and the background work the operator agreed to end.
   */
  async #terminalQuiet(session: Session, action: SwitchAction): Promise<{ error: string; background?: true } | null> {
    const reading: MarkerReading | undefined = session.nativeSessionId === null ? undefined : this.ports.runner.markers([session]).get(session.nativeSessionId);

    // A turn that ended with background work still running reads `running` with that work as its detail: it asks for consent below.
    const marked = reading?.observed == null ? session : { ...session, state: reading.observed.state, stateDetail: reading.observed.detail };

    if (reading?.observed != null && reading.observed.state !== 'idle' && reading.observed.state !== 'failed' && backgroundCounts(marked) === null) {
      return { error: t('harness.turnRuns.error') };
    }

    const activity = (await this.ports.runner.heldActivity?.(session.id)) ?? { clients: 0, lastInputAt: null };

    if ('error' in activity) {
      return { error: activity.error };
    }

    if (activity.lastInputAt !== null && this.ports.now() - activity.lastInputAt < INPUT_SETTLE_MS) {
      return { error: t('harness.typedLately.error') };
    }

    const background = backgroundCounts(marked);
    const count = background === null ? 0 : background.agents + background.shells + background.other;

    if (count > 0 && !action.endsBackgroundWork) {
      return { error: switchEnds(count, 0), background: true };
    }

    return null;
  }

  /**
   * Settles the switch a stopped server left in a session's record (§10.2, G-S), never starting a process: the old leg still live keeps the
   * session in its mode; a new leg the holder runs completes it; with none, the session is left ended in the new mode, or failed on leftovers. A
   * holder it cannot read, or a leg still starting, waits for the next read.
   */
  async recover(sessions: readonly Session[]): Promise<void> {
    const left = sessions.filter((session) => heldOf(session)?.switching !== undefined && !this.#running.has(session.id));

    if (left.length === 0) {
      return;
    }

    const found = await this.ports.holder(false);

    if (!('holder' in found)) {
      return;
    }

    let entries: SessionEntry[];

    try {
      entries = await found.holder.list();
    } catch {
      return;
    }

    for (const session of left) {
      const record = heldOf(session)!;
      const switching = record.switching!;
      const entry = entries.find((one) => one.session === session.id && one.exitedAt === null);
      const launch = entry?.owner?.launch;
      const step = (one: SwitchStep) => this.ports.send({ type: 'mode-switch', sessionId: session.id, step: one });
      const base = { to: switching.to, expectedLaunch: switching.from, previousRecord: session.harnessRecord ?? null };

      if (entry?.starting === true) {
        continue;
      }

      if (entry !== undefined && launch === switching.from) {
        this.ports.log(`session ${session.id}: the switch to ${t(WORDS[switching.to])} was interrupted; it still runs in ${t(WORDS[record.mode])}`, 'warn');
        step({ ...base, step: 'failed', error: t('claude.switch.interrupted.error', { to: t(WORDS[switching.to]), from: t(WORDS[record.mode]) }), harnessRecord: withRecord(record, { switching: undefined }) });
        continue;
      }

      // A new leg whose screen the holder does not serve waits for the next read; one that exited since the list is settled as none running.
      const start = entry !== undefined && launch === switching.next && switching.to === 'terminal' ? await this.#startOf(found.holder, { ...session, launchId: switching.next, harnessRecord: heldRecord(record.codeMode, switching.to) }, null) : 'ready';

      if (start === 'unknown') {
        continue;
      }

      if (entry !== undefined && launch === switching.next && start !== 'gone') {
        step({ ...base, step: 'done', permissionMode: switching.permissionMode, launchId: switching.next, harnessRecord: heldRecord(record.codeMode, switching.to), ...(start === 'prompt' ? { startPrompt: START_PROMPT } : {}), ...(record.mode === switching.to ? { restart: true as const } : {}) });
        continue;
      }

      if (entry !== undefined && start !== 'gone') {
        continue;
      }

      const leftovers = await this.ports.runner.leftovers?.(switching.tree);

      if (leftovers !== undefined && !Array.isArray(leftovers)) {
        continue;
      }

      const error =
        leftovers !== undefined && leftovers.length > 0
          ? t('claude.leftovers.error', { pids: leftovers.map((one) => one.pid).join(', ') })
          : t('claude.switch.failed.error', { to: t(WORDS[switching.to]) });

      step({ ...base, step: 'failed', error, ended: true, harnessRecord: heldRecord(record.codeMode, switching.to) });
    }
  }
}

/** The background work a switch would end, as its refusal names it (§10.1, D4). */
function switchEnds(tasks: number, crons: number): string {
  return t('claude.switch.ends.note', { count: tasks + crons, work: backgroundWords(tasks, crons) });
}
