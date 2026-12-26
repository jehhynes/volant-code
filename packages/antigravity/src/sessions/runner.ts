import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { executableFile } from '@volant/core/exec';
import { heldActivity, stopHeld } from '@volant/core/sessions/heldHost';
import type { CredentialPort, Launch, LiveState, MarkerReading, ObservedSession, Reconciled, SessionTarget, StartAction, StartResult, StopFailure } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Session } from '@volant/domain/model';
import { HolderError } from '@volant/holder';
import type { HolderAccess, HolderLookup, SessionEntry } from '@volant/holder';
import { ANTIGRAVITY_ID, variantOf } from '../models.js';
import { AGY_MODE, agyMode, SKIP_PERMISSIONS } from '../settings.js';
import { agyOf, NO_HOOK } from '../view.js';
import type { AgyObserver } from './observer.js';
import { agyEnvironment, COLS, launchSettings, resumeArgs, ROWS, startArgs, writeLaunch } from './launch.js';

/** How long a start waits for its launch's first hook, which gives the conversation's ID. */
export const START_WAIT_MS = 20_000;
const POLL_MS = 500;

/** Why a start was not found: Antigravity's program is missing. */
export const AGY_NOT_FOUND = 'The Antigravity CLI (agy) was not found. Install it, or set its path in Settings › Models and harnesses.';

export interface AgyRunnerDeps {
  launch(): Launch;
  volantFolder: string;
  holder(start: boolean): Promise<HolderLookup>;
  /** The Node.js the hooks and reports run (`sessions.nodePath`). */
  nodePath(): string;
  /** The session's instructions: its report contract and the conversation rules with Antigravity's lines. */
  instructions(contract: string, cwd: string, workItemId: number): string;
  /** The variant IDs the latest `agy models` read listed; null before any read. */
  variants(): ReadonlySet<string> | null;
  artifactsDir(cwd: string, workItemId: number): string;
  workItemKey(workItemId: number): string | null;
  observer: AgyObserver;
  idleMs: number;
  now(): number;
  sleep(ms: number): Promise<void>;
  newId?(): string;
  environment?: NodeJS.ProcessEnv;
  /** Issues each spawn's report credential. */
  credentials: Pick<CredentialPort, 'issue'>;
  log(line: string, level?: LogLevel): void;
}

/** The screen's last non-empty lines, which say why a process exited. */
function lastLines(text: string, count = 5): string {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .slice(-count)
    .join('\n');
}

/**
 * Runs `agy` sessions held in the terminal holder: one start and one resume recipe, each launch's files written before its spawn. No flag sets the
 * conversation's ID, so a start learns it from its launch's first hook, and stays unconfirmed, never failed, while its process may run without one.
 */
export class AgyRunner {
  constructor(private readonly deps: AgyRunnerDeps) {}

  newLaunchId(): string {
    return this.deps.newId?.() ?? randomUUID();
  }

  /** The variant to launch for a model and effort; why not when the latest list does not name it, since `agy` would silently run another (AG21). */
  variant(model: string | null, effort: string | null): { variant: string } | { error: string } {
    if (model === null) return { error: 'No Antigravity model is chosen for the session.' };

    const variant = variantOf(model, effort);
    const listed = this.deps.variants();

    return listed === null || listed.has(variant) ? { variant } : { error: `Antigravity does not list ${variant}${effort === null ? '' : ` (${model} at ${effort} effort)`}, so the session was not started.` };
  }

  async start(action: StartAction): Promise<StartResult> {
    const launchId = action.launchId ?? this.newLaunchId();
    const chosen = this.variant(action.model, action.effort);

    if ('error' in chosen) return chosen;

    const structured = action.mode === 'structured';
    // ACP uses the same global hook and VOLANT_LAUNCH to read instructions. Only the terminal consumes --settings.
    const settings = writeLaunch(
      this.deps.volantFolder,
      launchId,
      this.deps.instructions(action.contract, action.cwd, action.workItemId),
      launchSettings(action.cwd, this.deps.nodePath(), this.deps.volantFolder, action.sessionId),
    );
    const spawned = await this.#spawn(
      action.sessionId,
      action.workItemId,
      null,
      `${action.name} ${launchId.slice(0, 8)}`.trim(),
      startArgs(action.prompt, chosen.variant, settings, action.permissionMode),
      action.cwd,
      { launchId, expected: launchId, structured, bypass: action.permissionMode === 'bypassPermissions' },
    );

    if ('error' in spawned) {
      return spawned.mayRun === true
        ? { launchId, unconfirmed: `The terminal host did not confirm the start: ${spawned.error}` }
        : { error: spawned.error, ...(spawned.missing === true ? { missing: true as const } : {}) };
    }

    if (structured) {
      const result = await this.#open(spawned.holder, action.sessionId, launchId, action.cwd, '', action.permissionMode, chosen.variant, action.prompt);
      if (result.error !== undefined) return result;
      return { shortId: result.id.slice(0, 8), nativeSessionId: result.id, launchId };
    }
    return this.#confirm(spawned.holder, action.sessionId, launchId);
  }

  async #open(holder: HolderAccess, session: string, launch: string, cwd: string, conversation: string, mode: string, variant: string, prompt: string) {
    try {
      const pipe = await this.deps.observer.attach(holder, session, launch, conversation);
      await pipe.start(cwd, agyMode(mode || AGY_MODE), variant);
      if (prompt) await pipe.prompt(prompt);
      return { id: pipe.conversation };
    } catch (error) {
      await holder.kill(session, launch).catch(() => undefined);
      return { error: 'Antigravity could not open the structured session: ' + (error as Error).message };
    }
  }

  /** Waits for the launch's first hook of its own conversation; an exit fails the start with the screen's last lines. */
  async #confirm(holder: HolderAccess, sessionId: string, launchId: string): Promise<StartResult> {
    for (const until = this.deps.now() + START_WAIT_MS; ;) {
      const conversation = this.deps.observer.hooks(launchId).conversation;

      if (conversation !== null) return { shortId: conversation.slice(0, 8), nativeSessionId: conversation, launchId };

      let entry: SessionEntry | undefined;

      try {
        entry = (await holder.list()).find((one) => one.session === sessionId);
      } catch {
        entry = undefined;
      }

      if (entry !== undefined && entry.exitedAt !== null) {
        const screen = await holder.screen(sessionId).catch(() => ({ text: '' }));
        const lines = lastLines(screen.text);

        return { error: `Antigravity exited with code ${String(entry.exitCode)} before the session started${lines === '' ? '.' : `: ${lines}`}` };
      }

      if (this.deps.now() >= until) return { launchId, unconfirmed: NO_HOOK };

      await this.deps.sleep(POLL_MS);
    }
  }

  /**
   * Resumes an ended session's conversation in the holder under a new launch, on its recorded variant, with its current instructions, which the
   * hook script injects at the first model call. A spawn whose answer was lost resumes `unconfirmed`.
   */
  async resumeHeld(
    session: Pick<Session, 'id' | 'harness' | 'nativeSessionId' | 'cwd' | 'workItemId' | 'harnessRecord' | 'effort' | 'launched' | 'launchId'>,
    permissionMode: string,
    label: string,
    launch: string | undefined,
    contract: string,
  ): Promise<{ launchId: string; unconfirmed?: string } | { error: string }> {
    if (session.nativeSessionId === null) return { error: 'The session never reported its conversation, so it cannot be resumed.' };

    const launchId = launch ?? this.newLaunchId();
    const chosen = this.variant(session.launched ?? null, session.effort ?? null);

    if ('error' in chosen) return chosen;

    const structured = agyOf(session, ANTIGRAVITY_ID)?.structured === true;
    const settings = writeLaunch(
      this.deps.volantFolder,
      launchId,
      this.deps.instructions(contract, session.cwd, session.workItemId),
      launchSettings(session.cwd, this.deps.nodePath(), this.deps.volantFolder, session.id),
    );
    const spawned = await this.#spawn(session.id, session.workItemId, session.nativeSessionId, label, resumeArgs(session.nativeSessionId, chosen.variant, settings, permissionMode), session.cwd, {
      launchId,
      expected: session.launchId ?? null,
      structured,
      bypass: permissionMode === 'bypassPermissions',
    });

    if ('error' in spawned) return spawned.mayRun === true ? { launchId, unconfirmed: spawned.error } : { error: spawned.error };

    if (structured) {
      const result = await this.#open(spawned.holder, session.id, launchId, session.cwd, session.nativeSessionId, permissionMode, chosen.variant, '');
      if (result.error !== undefined) return result;
    }
    return { launchId };
  }

  /**
   * Spawns `agy` in a pseudo-terminal under `launchId`, with a report credential issued for it while the session runs under `expected`. `mayRun`:
   * the spawn failed without the holder refusing it, so the process may run. `bypass` gives `agy acp` the flag a terminal launch's `args` carry.
   */
  async #spawn(
    sessionId: string,
    workItemId: number,
    nativeSessionId: string | null,
    label: string,
    args: string[],
    cwd: string,
    { launchId, expected, structured, bypass }: { launchId: string; expected: string | null; structured: boolean; bypass: boolean },
  ): Promise<{ holder: HolderAccess } | { error: string; mayRun?: true; missing?: true }> {
    const found = await this.deps.holder(true);

    if (!('holder' in found)) return { error: 'error' in found ? found.error : 'The terminal host did not start.' };

    const launch = this.deps.launch();
    const file = executableFile(launch.file);

    if (isAbsolute(file) && !existsSync(file)) {
      this.deps.log(`Antigravity was not found at ${launch.file}.`, 'warn');

      return { error: AGY_NOT_FOUND, missing: true };
    }

    const artifacts = this.deps.artifactsDir(cwd, workItemId);

    makeArtifactsDir(artifacts);

    const credential = expected === null ? null : this.deps.credentials.issue(sessionId, expected, launchId);

    if (credential === null) return { error: 'The session changed while it started; try again.' };

    try {
      const env = agyEnvironment(this.deps.environment ?? process.env, launch.program, this.deps.volantFolder, launchId, artifacts, credential);

      await found.holder.spawn({
        session: sessionId,
        label,
        owner: { session: sessionId, workItemId, key: this.deps.workItemKey(workItemId), nativeSessionId, role: 'agent', launch: launchId },
        file,
        cwd,
        env,
        ...(structured ? { io: 'pipe' as const, args: [...launch.args, 'acp', '--add-dir', artifacts, ...(bypass ? [SKIP_PERMISSIONS] : [])] } : { args: [...launch.args, '--add-dir', artifacts, ...args], cols: COLS, rows: ROWS }),
      });
    } catch (error) {
      return { error: (error as Error).message, ...(error instanceof HolderError && !error.refused && !error.notSent ? { mayRun: true as const } : {}) };
    }

    return found;
  }

  /**
   * The given sessions' liveness from the holder's list and their state from the observer; a session the holder no longer holds live has ended. A
   * held session with no terminal attached whose turn ended is idle from its turn's end, and released past the idle limit.
   */
  async observe(sessions: Session[]): Promise<{ sessions: ObservedSession[]; identities: []; gone?: true; idle: string[]; idleSince: Record<string, number>; unobserved: string[] } | { error: string }> {
    const found = await this.deps.holder(false);

    if ('gone' in found) return { sessions: [], identities: [], gone: true, idle: [], idleSince: {}, unobserved: [] };
    if ('error' in found) return found;

    let entries: SessionEntry[];

    try {
      entries = await found.holder.list();
    } catch (error) {
      return { error: (error as Error).message };
    }

    const observed: ObservedSession[] = [];
    const idle: string[] = [];
    const idleSince: Record<string, number> = {};
    const unobserved: string[] = [];
    const now = this.deps.now();

    for (const session of sessions) {
      const entry = entries.find((one) => one.session === session.id);

      // A restart, or its recovery, decides the session, also while neither process runs.
      if (agyOf(session, ANTIGRAVITY_ID)?.restarting !== undefined) {
        unobserved.push(session.id);
        continue;
      }

      if (entry === undefined || entry.exitedAt !== null) continue;

      if (entry.io === 'pipe' && session.launchId && session.nativeSessionId && entry.owner?.launch === session.launchId && !this.deps.observer.acp(session.launchId)) {
        try {
          await this.deps.observer.attach(found.holder, session.id, session.launchId, session.nativeSessionId);
        } catch (error) {
          this.deps.log(`Could not reconnect to Antigravity session ${session.id}: ${(error as Error).message}`, 'warn');
          unobserved.push(session.id);
          continue;
        }
      }
      const read = await this.deps.observer.state(session);
      const tree = entry.tree === undefined ? {} : { tree: entry.tree };

      if (read === null || read.observed === null) {
        unobserved.push(session.id);
        continue;
      }

      const ended = read.observed.state === 'idle' || read.observed.state === 'failed';
      const since = Math.max(entry.startedAt, entry.lastInputAt ?? 0, ended ? (this.deps.observer.acp(session.launchId)?.marker()?.at ?? read.hooks.last?.at ?? 0) : (entry.lastOutputAt ?? 0));

      idleSince[session.id] = since;

      // The idle limit ends a session after a turn end the flow has applied, so a newer turn this read found keeps it.
      if (entry.clients === 0 && ended && (session.state === 'idle' || session.state === 'failed') && now - since >= this.deps.idleMs) idle.push(session.id);

      observed.push({ sessionId: session.id, ...read.observed, ...tree });
    }

    return { sessions: observed, identities: [], idle, idleSince, unobserved };
  }

  /** Each session's turn-end marker, which a release reads to see that its turn still ended. */
  markers(sessions: Session[]): Map<string, MarkerReading> {
    const readings = new Map<string, MarkerReading>();

    for (const session of sessions) {
      if (session.launchId == null || session.nativeSessionId === null) continue;

      const marker = this.deps.observer.marker(session.launchId);

      if (marker !== null) readings.set(session.nativeSessionId, marker);
    }

    return readings;
  }

  async heldActivity(sessionId: string): Promise<{ clients: number; lastInputAt: number | null; lastOutputAt: number | null } | { error: string }> {
    return heldActivity(await this.deps.holder(false), sessionId);
  }

  async stop(target: SessionTarget): Promise<StopFailure | null> {
    return stopHeld(await this.deps.holder(false), target);
  }

  /**
   * Settles a session a stopped server left starting: one the holder no longer holds failed to start; one whose launch's hooks name its
   * conversation started; one still running without a hook stays unconfirmed, with why, and is asked about again.
   */
  async reconcile(sessions: Session[]): Promise<Reconciled[]> {
    const found = await this.deps.holder(false);

    return Promise.all(
      sessions.map(async (session): Promise<Reconciled> => {
        if (!('holder' in found)) return 'error' in found ? { sessionId: session.id, pending: found.error } : { sessionId: session.id, failed: 'The terminal host stopped while the session was starting.' };

        const entry = await found.holder.list().then(
          (entries) => entries.find((one) => one.session === session.id),
          () => null,
        );

        if (entry === null) return { sessionId: session.id, pending: 'The terminal host did not answer.' };

        const conversation = session.launchId == null ? null : this.deps.observer.hooks(session.launchId).conversation;

        if (conversation !== null) return { sessionId: session.id, started: { shortId: conversation.slice(0, 8), nativeSessionId: conversation } };

        if (entry === undefined || entry.exitedAt !== null)
          return {
            sessionId: session.id,
            failed: entry === undefined ? 'The server stopped while the session was starting.' : `Antigravity exited with code ${String(entry.exitCode)} before its session hook was received.`,
          };

        // A pipe that never finished startup cannot run the original prompt without the lost handshake.
        if (entry.io === 'pipe' && session.launchId && entry.owner?.launch === session.launchId && !this.deps.observer.acp(session.launchId)) {
          try {
            await found.holder.kill(session.id, session.launchId);
          } catch (error) {
            return { sessionId: session.id, pending: 'Could not stop the incomplete Antigravity launch: ' + (error as Error).message };
          }
          return { sessionId: session.id, failed: 'Antigravity startup was interrupted. Check the working folder before starting again.' };
        }
        return { sessionId: session.id, pending: NO_HOOK };
      }),
    );
  }
}

/** Makes a work item's artifact folder, with a `.gitignore` that ignores everything in it; a folder that cannot be made fails nothing. */
export function makeArtifactsDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.gitignore'), '*\n', { flag: 'wx' });
  } catch {
    // Made before, or not writable.
  }
}
