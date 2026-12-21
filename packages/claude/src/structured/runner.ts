import type { Reconciled, StartAction, StartResult } from '@volant/domain/contract/harness';
import type { PermissionMode, Session } from '@volant/domain/model';
import type { HolderAccess, HolderLookup } from '@volant/holder';
import type { CodeModeRunner } from '../sessions/codeMode.js';
import { resumeModel } from '../sessions/codeMode.js';
import { heldOf } from '../sessions/record.js';
import { structuredResumeArgs, structuredStartArgs } from './args.js';
import type { Live, StructuredSessions } from './live.js';

/** How long a structured leg's start waits for its `initialize` answer, as a terminal start waits for its evidence. */
export const STRUCTURED_START_MS = 60_000;

/** The roster's live Claude processes, as `claude agents --json` lists them. */
export type Roster = () => Promise<Array<{ sessionId: string; pid?: number }> | { error: string }>;

export interface StructuredRunnerPorts {
  /** The held runner, whose spawn and owner both modes share. */
  held: Pick<CodeModeRunner, 'spawn' | 'owner' | 'artifactsDir'>;
  sessions: StructuredSessions;
  holder(start: boolean): Promise<HolderLookup>;
  roster: Roster;
  /** Whether Claude keeps a transcript of the session, which a resume needs and which shows that a start's first message arrived. */
  transcriptExists(cwd: string, nativeSessionId: string): boolean;
  /** Whether the session's transcript has a line with this UUID, as the first message's line has its launch ID. */
  transcriptHas(cwd: string, nativeSessionId: string, uuid: string): boolean;
  newId(): string;
  log(line: string, level?: 'warn'): void;
}

/** The user line that carries a message to a structured leg; `uuid` names it in the stream and the transcript (§6). */
export function userLine(uuid: string, text: string): object {
  return { type: 'user', uuid, session_id: '', parent_tool_use_id: null, message: { role: 'user', content: text } };
}

/**
 * Why another Claude process may write to the session: the roster lists one with its native session ID other than `own` (the leg's own pid), or
 * the roster could not be read, which is as uncertain (§10.3). Null when none does.
 */
export async function rosterRefusal(roster: Roster, nativeSessionId: string, own: number | null = null): Promise<string | null> {
  const read = await roster().catch((error: Error) => ({ error: error.message }));

  if (!Array.isArray(read)) {
    return `Volant Code could not check that no other Claude process runs this session: ${read.error}`;
  }

  const other = read.find((entry) => entry.sessionId === nativeSessionId && (own === null || entry.pid !== own));

  return other === undefined ? null : `Another Claude process${other.pid === undefined ? '' : ` (pid ${other.pid})`} runs this session; close it first.`;
}

/**
 * Starts and resumes structured Claude legs in the holder as pipe programs (§4, §5): the spawn the terminal legs use, then a fresh follow of the
 * launch's stdout, its `initialize` answer, and the first message over stdin under the launch ID as its UUID, without waiting for `system/init`.
 */
export class StructuredRunner {
  /** Launches `reconcile` began to end, as `<session> <launch>`: a later reconcile finishes ending them, whatever evidence comes after. */
  readonly #ending = new Set<string>();

  constructor(private readonly ports: StructuredRunnerPorts) {}

  async start(action: StartAction): Promise<StartResult> {
    const nativeSessionId = action.nativeSessionId ?? this.ports.newId();
    const launchId = action.launchId ?? this.ports.newId();
    const codeMode = heldOf(action)?.codeMode !== false;
    const artifacts = this.ports.held.artifactsDir(action.cwd, action.workItemId);
    const spawned = await this.ports.held.spawn(this.ports.held.owner(action.sessionId, action.workItemId, nativeSessionId), `${action.name} ${nativeSessionId}`, structuredStartArgs({ ...action, artifacts }, nativeSessionId, codeMode), action.cwd, { launchId, expected: launchId }, artifacts, codeMode, 'pipe');
    const unconfirmed = (why: string): StartResult => ({ shortId: nativeSessionId.slice(0, 8), nativeSessionId, launchId, pending: `The terminal host did not confirm the start: ${why}` });

    if ('error' in spawned) {
      return spawned.mayRun === true ? unconfirmed(spawned.error) : { error: spawned.error, ...(spawned.missing === true ? { missing: true as const } : {}) };
    }

    const begun = await this.#begin(spawned.holder, action.sessionId, launchId, action.prompt);

    return 'error' in begun ? begun : { shortId: nativeSessionId.slice(0, 8), nativeSessionId, launchId };
  }

  /**
   * Resumes an ended structured session, or starts the other mode's leg of a switch, under `launch` with its current `contract`; one started
   * with no prompt (`fresh`) and with no transcript yet starts again under its session ID and that name (§10.2, revision 12). Refused while
   * another Claude process runs the session (§10.3).
   */
  async resumeHeld(
    session: Pick<Session, 'id' | 'kind' | 'harness' | 'nativeSessionId' | 'cwd' | 'workItemId' | 'harnessRecord' | 'effort' | 'launched' | 'launchId'>,
    permissionMode: PermissionMode,
    label: string,
    launch: string,
    contract: string,
    fresh?: { name: string },
  ): Promise<{ launchId: string; unconfirmed?: string } | { error: string }> {
    if (session.nativeSessionId === null) {
      return { error: 'The session never started, so it cannot be resumed.' };
    }

    const refused = await rosterRefusal(this.ports.roster, session.nativeSessionId);

    if (refused !== null) {
      return { error: refused };
    }

    const codeMode = heldOf(session)?.codeMode !== false;
    const artifacts = this.ports.held.artifactsDir(session.cwd, session.workItemId);
    const again = fresh !== undefined && !this.ports.transcriptExists(session.cwd, session.nativeSessionId);
    const args = again
      ? structuredStartArgs({ kind: session.kind, permissionMode, name: fresh.name, model: resumeModel(session), effort: session.effort ?? null, contract, artifacts }, session.nativeSessionId, codeMode)
      : structuredResumeArgs(session.kind, session.nativeSessionId, permissionMode, contract, artifacts, codeMode, session.effort ?? null, resumeModel(session));
    const spawned = await this.ports.held.spawn(this.ports.held.owner(session.id, session.workItemId, session.nativeSessionId), label, args, session.cwd, { launchId: launch, expected: session.launchId ?? null }, artifacts, codeMode, 'pipe');

    if ('error' in spawned) {
      return spawned.mayRun === true ? { launchId: launch, unconfirmed: spawned.error } : { error: spawned.error };
    }

    const begun = await this.#begin(spawned.holder, session.id, launch, '');

    return 'error' in begun ? begun : { launchId: launch };
  }

  /**
   * A structured session a stopped server left starting: one the holder runs is followed from its kept lines; it started when its first message
   * reached the CLI, or when it had none. One whose first message nothing shows fails and is ended, never sent again (revision 12).
   */
  async reconcile(session: Session): Promise<Reconciled> {
    const found = await this.ports.holder(false);

    if (!('holder' in found)) {
      return 'error' in found ? { sessionId: session.id, pending: found.error } : { sessionId: session.id, failed: 'The server stopped while the session was starting.' };
    }

    const entry = await found.holder.list().then((entries) => entries.find((one) => one.session === session.id && one.exitedAt === null), () => null);

    if (entry === null) {
      return { sessionId: session.id, pending: 'The terminal host did not answer.' };
    }

    if (entry === undefined || session.nativeSessionId === null || session.launchId == null) {
      return { sessionId: session.id, failed: 'The server stopped while the session was starting.' };
    }

    if (entry.starting) {
      return { sessionId: session.id, pending: 'The session is still starting.' };
    }

    const nativeSessionId = session.nativeSessionId;
    let live: Live;

    try {
      live = await this.ports.sessions.follow(session.id, session.launchId, found.holder, false);
      await this.ports.sessions.until(live, () => live.replayed && live.reader.pid !== null, STRUCTURED_START_MS, 'Claude did not answer its initialize request.');
    } catch (error) {
      return { sessionId: session.id, pending: (error as Error).message };
    }

    const key = `${session.id} ${session.launchId}`;
    // Only the first message's own UUID proves it arrived; a transcript alone does not.
    const reached = session.promptless === true || live.reader.commands.has(session.launchId) || this.ports.transcriptHas(session.cwd, nativeSessionId, session.launchId);

    if (!reached || this.#ending.has(key)) {
      this.#ending.add(key);
      const unended = await this.#end(found.holder, session.id, session.launchId);

      if (unended !== '') {
        // The leg may still run, so it is not reported ended: the next reconcile tries to end it again.
        return { sessionId: session.id, pending: `Volant Code could not tell that the first message reached Claude, nor end the session; it tries again.${unended}`, attention: true };
      }

      this.#ending.delete(key);
      return { sessionId: session.id, failed: 'The server stopped before the first message reached Claude, so the session was ended; start it again.' };
    }

    return { sessionId: session.id, started: { shortId: nativeSessionId.slice(0, 8), nativeSessionId } };
  }

  /**
   * Follows the new leg, asks `initialize` and writes the first message, if any, under the launch ID. A leg that exits or does not answer fails
   * with its stderr's end, and is ended.
   */
  async #begin(holder: HolderAccess, sessionId: string, launch: string, prompt: string): Promise<{ error: string } | { pid: number | null }> {
    let live: Live;

    try {
      live = await this.ports.sessions.follow(sessionId, launch, holder, true);
    } catch (error) {
      return { error: `${(error as Error).message}${await this.#end(holder, sessionId, launch)}` };
    }

    // Not awaited before the first message: `system/init` comes only with the first turn (§4).
    const answer = this.ports.sessions.control(live, { subtype: 'initialize' }, STRUCTURED_START_MS);

    if (prompt !== '') {
      try {
        await this.ports.sessions.write(live, userLine(launch, prompt));
      } catch (error) {
        answer.catch(() => undefined);

        return { error: `The first message did not reach Claude: ${(error as Error).message}${await this.#end(holder, sessionId, launch)}` };
      }
    }

    try {
      await answer;
    } catch (error) {
      const exited = live.exited;

      if (exited !== null) {
        const tail = exited.stderr.trim().split('\n').slice(-5).join('\n');

        return { error: `Claude exited with code ${String(exited.code)} before the session started${tail === '' ? '.' : `: ${tail}`}` };
      }

      return { error: `${(error as Error).message}${await this.#end(holder, sessionId, launch)}` };
    }

    return { pid: live.reader.pid };
  }

  /** Ends the leg under its own launch; what to add to a failure when that fails too. */
  async #end(holder: HolderAccess, sessionId: string, launch: string): Promise<string> {
    this.ports.sessions.expectExit(sessionId, launch);

    return holder.kill(sessionId, launch).then(
      () => '',
      (error: Error) => ` Ending it failed too: ${error.message}`,
    );
  }
}
