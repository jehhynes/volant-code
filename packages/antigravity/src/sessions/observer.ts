import { screenLines } from '@volant/core/terminal/screenLines';
import type { LiveState, MarkerReading } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { launchFiles } from '../hooks/script.js';
import { readScreen } from '../terminal/screen.js';
import type { AgyScreen } from '../terminal/screen.js';
import type { HolderAccess } from '@volant/holder';
import { AgyAcp } from './acp.js';
import { WAITS } from '../view.js';
import { hookState, LaunchLog, runningCalls } from './events.js';
import type { HookEvent, LaunchHooks } from './events.js';

/** How often a session whose hooks say it runs has its screen read, for a prompt or an interrupt that fires no hook. */
export const SCREEN_MS = 1_000;

export type Observed = { state: LiveState; detail: string | null };

/**
 * One reconciliation rule for a launch (plan, Live state): the holder decides whether its process exists (its caller); its own conversation's
 * hooks set progress (`hookState`); the screen adds what hooks miss, a prompt that waits on the operator and an Esc's interrupt, which fire none
 * (AG9, AG19); a subagent's events never start or end the parent's turn; an unread screen keeps the hooks' state.
 */
export function reconcile(hooks: LaunchHooks, screen: AgyScreen | null): Observed | null {
  const base = hookState(hooks);

  if (base === null || base.state !== 'running' || screen === null) return base;

  if (screen.waits !== null) return { state: 'waiting', detail: screen.waits === 'question' ? WAITS.question : WAITS.permission };

  // Esc ends a turn with no hook; its note above an empty input box shows the turn ended. Background work keeps running.
  if (base.detail === null && screen.interrupted && screen.ready) return { state: 'idle', detail: null };

  return base;
}

export interface ObserverPorts {
  volantFolder: string;
  /** The session's screen from the holder; null when it shows none. */
  screen(sessionId: string): Promise<{ data: string; cols: number; rows: number } | null>;
  now(): number;
}

/** Each launch's event log and last screen, which the roster reads and the conversation's polls share; launches no longer read are dropped. */
export class AgyObserver {
  readonly #pipes = new Map<string, AgyAcp>();
  /** Set by the conversation adapter: hears each change of a structured session's open requests. */
  requestsChanged: (() => void) | null = null;
  acp(launch: string | null | undefined) {
    const pipe = launch == null ? undefined : this.#pipes.get(launch);
    return pipe?.closed ? undefined : pipe;
  }

  async attach(holder: HolderAccess, id: string, launch: string, conversation: string) {
    const pipe = new AgyAcp(holder, id, launch, conversation, this.ports.now, () => this.requestsChanged?.());
    this.#pipes.set(launch, pipe);
    try {
      await pipe.follow();
      return pipe;
    } catch (error) {
      pipe.close();
      throw error;
    }
  }

  readonly #logs = new Map<string, LaunchLog>();
  /** Each session's last screen, with the hook it was read under; a later hook's turn reads the screen again. */
  readonly #screens = new Map<string, { at: number; read: number; last: HookEvent | null; screen: AgyScreen | null }>();
  /** Counts screen reads as they begin, so an older read that answers late yields to a newer one. */
  #screenReads = 0;
  /** Each launch's turn the screen showed interrupted, by the hook it ran on and when the interrupt was first seen; a newer hook replaces it. */
  readonly #interrupts = new Map<string, { last: HookEvent; at: number }>();

  constructor(private readonly ports: ObserverPorts) {}

  /** The launch's hooks so far. */
  hooks(launchId: string): LaunchHooks {
    let log = this.#logs.get(launchId);

    if (log === undefined) {
      log = new LaunchLog(launchFiles(this.ports.volantFolder, launchId).events);
      this.#logs.set(launchId, log);
    }

    return log.read();
  }

  /**
   * The session's state now under its launch: its hooks, and while they say it runs, its screen, read at most every `SCREEN_MS`. A launch with
   * no hook yet whose session still shows a turn is idle: a resume, as a restart's, fires no hook until its first model call (AG9), and waits
   * for input; a session that ended its turn, as at a usage limit, keeps its state.
   */
  async state(session: Pick<Session, 'id' | 'launchId' | 'state'>): Promise<{ observed: Observed | null; hooks: LaunchHooks } | null> {
    if (session.launchId == null) return null;

    const before = this.hooks(session.launchId);
    const pipe = this.acp(session.launchId);
    if (pipe) return { hooks: before, observed: pipe.marker()?.observed ?? hookState(before) ?? { state: 'idle' as const, detail: null } };
    const reads = hookState(before)?.state === 'running';
    const shown = reads ? await this.#screen(session.id, before.last) : null;
    const hooks = reads ? this.hooks(session.launchId) : before;
    // A hook that came while the screen was read leaves it unclear which turn the screen shows, so this read decides by the hooks alone.
    const screen = hooks === before ? shown : null;
    const base = hookState(hooks);
    const observed = reconcile(hooks, screen) ?? (hooks.last === null && (session.state === 'running' || session.state === 'waiting') ? { state: 'idle' as const, detail: null } : null);

    if (base?.state === 'running' && observed?.state === 'idle' && hooks.last !== null && this.#interrupts.get(session.launchId)?.last !== hooks.last) {
      this.#interrupts.set(session.launchId, { last: hooks.last, at: this.ports.now() });
      hooks.running.clear();
    }

    return { observed, hooks };
  }

  /**
   * The launch's turn-end marker without reading its screen: its last hook and the state it gives, or, while no hook came after an interrupt
   * the screen showed, idle since the interrupt was seen, since an Esc writes no hook.
   */
  marker(launchId: string): MarkerReading | null {
    const marker = this.acp(launchId)?.marker();
    if (marker) return marker;
    const hooks = this.hooks(launchId);

    if (hooks.last === null) return null;

    const interrupt = this.#interrupts.get(launchId);

    if (interrupt?.last === hooks.last) return { at: interrupt.at, observed: { state: 'idle', detail: null } };

    return { at: hooks.last.at, observed: hookState(hooks) };
  }

  /** The labels of the launch's own running calls, oldest first; an interrupt the screen showed emptied them, since an Esc writes no hook. */
  running(launchId: string): string[] {
    return runningCalls(this.hooks(launchId));
  }

  /** The screen as last read under the hook `last`, read again once `SCREEN_MS` passed or another hook came; null when it could not be read. */
  async #screen(sessionId: string, last: HookEvent | null): Promise<AgyScreen | null> {
    const now = this.ports.now();
    const cached = this.#screens.get(sessionId);

    if (cached !== undefined && cached.last === last && now - cached.at < SCREEN_MS) return cached.screen;

    const read = ++this.#screenReads;
    let screen: AgyScreen | null = null;

    try {
      const snapshot = await this.ports.screen(sessionId);

      screen = snapshot === null ? null : readScreen((await screenLines(snapshot)).drawn);
    } catch {
      // An unread screen keeps the hooks' state.
    }

    const newer = this.#screens.get(sessionId);

    // A read that began after this one answered first; its screen is the newer state.
    if (newer !== undefined && newer.read > read) return newer.screen;

    this.#screens.set(sessionId, { at: now, read, last, screen });

    return screen;
  }

  close() {
    for (const pipe of this.#pipes.values()) pipe.close();
    this.#pipes.clear();
    this.keep([]);
  }

  /** Forgets the launches and screens of sessions not in `live`. */
  keep(live: ReadonlyArray<Pick<Session, 'id' | 'launchId'>>): void {
    const launches = new Set(live.flatMap((one) => (one.launchId == null ? [] : [one.launchId])));
    const ids = new Set(live.map((one) => one.id));

    // A resume opens its pipe before the session returns to the active roster. Only the holder knows when it exits.
    for (const [launch, pipe] of this.#pipes)
      if (pipe.closed) {
        pipe.close();
        this.#pipes.delete(launch);
      }
    for (const [launch, log] of this.#logs) {
      if (!launches.has(launch)) {
        log.close();
        this.#logs.delete(launch);
        this.#interrupts.delete(launch);
      }
    }

    for (const id of this.#screens.keys()) {
      if (!ids.has(id)) this.#screens.delete(id);
    }
  }
}
