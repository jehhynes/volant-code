import { randomUUID } from 'node:crypto';
import { UNREAD_LIMIT } from '@volant/domain/model';
import type { LimitReading, Session } from '@volant/domain/model';
import { rateLimited } from '../usage/limit.js';
import type { LiveState, HarnessEvent } from '@volant/domain/contract/harness';
import type { LogLevel } from '@volant/domain/contract/log';
import type { PermissionEnd } from '@volant/domain/contract/permission';
import type { HolderAccess, HolderLookup, PipeTail } from '@volant/holder';
import { auditShape } from '@volant/core/shapes';
import { backgroundCounts } from '@volant/domain/list/group';
import { NOTHING_RUNNING } from '../transcript/subagents.js';
import type { ClaudeRunning } from '../transcript/subagents.js';
import { BACKGROUND_DETAIL, backgroundTasks } from '../hooks/hooks.js';
import { STREAM_IGNORED, STREAM_READ, StreamReader } from './stream.js';
import type { StreamChange, ToolRequest } from './stream.js';
import { heldOf } from '../sessions/record.js';

/** How long a control request (`initialize`, `interrupt`) waits for its answer; past it the outcome is unknown and shown, never retried (§6). */
export const CONTROL_MS = 10_000;
/** How long an interrupt waits for its settlement (D3) after its answer. */
export const SETTLE_MS = 30_000;
/** How long the floor waits before it is acked, so a burst of lines acks once. */
const ACK_MS = 1_000;
/**
 * How long a child session whose background work ended still reads as working: a task's end starts a turn just after it leaves the task list, or
 * just after the turn it ended in, and an idle between would end the child's result without that turn's reply.
 */
export const WAKE_MS = 3_000;
/** How often a reply's stream copy is published at most while Claude writes it (§7). */
export const LIVE_TEXT_MS = 250;
/** Why requests whose fate the reattach could not learn are shown without answer buttons (§5.1 step 5). */
export const MISSED = 'Volant Code may have missed a question from Claude.';
/** Why a request read from the kept lines cannot be answered yet: the reattach `initialize` has not said whether it is still pending. */
export const CHECKING = 'Volant Code is checking whether Claude still asks this.';
/** Why an open permission request ended when its launch's process did. */
export const PROCESS_ENDED = "The session's process ended.";

/** What the stream tells the conversation: a message the CLI accepted or dropped, the requests changed, or a note for the conversation. */
export interface StreamListener {
  accepted(sessionId: string, uuid: string, consumed: boolean): void;
  dropped(sessionId: string, uuid: string): void;
  requests(): void;
  /** `after`: the UUID of the transcript line the note follows, an interrupted turn's marker line; null to place it last. */
  note(sessionId: string, text: string, after: string | null): void;
  /** An MCP server of the launch failed, which each of its turns says again. */
  mcpFailed(sessionId: string, launch: string, server: string): void;
  /**
   * The text Claude has written so far of the API message `messageId`, each text block's, at most every `LIVE_TEXT_MS` for the launch; `command`:
   * the command its turn runs for.
   */
  text(sessionId: string, messageId: string, blocks: string[], command: string | null): void;
  /** What the session's running turn does changed (`activity`). */
  activity(sessionId: string): void;
  /** A text block of the API message `messageId` ended with `text`, at once, whatever the page was last shown. */
  finished(sessionId: string, messageId: string, text: string): void;
  /** A permission request of the launch ended by the stream's evidence or the launch's end, each once (design §3.3). */
  permissionEnded(sessionId: string, launch: string, request: ToolRequest, end: PermissionEnd): void;
}

export interface StructuredPorts {
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<HolderLookup>;
  session(id: string): Session | null;
  /** Tells the flow a state, a limit or an end. */
  send(event: Extract<HarnessEvent, { type: 'state-observed' | 'session-ended' }>): void;
  /** Whether a stop, release or switch of the session runs, which expects its process to exit. */
  ending(sessionId: string): boolean;
  /** The limit the session's transcript shows its turn ended at (D2: the transcript owns it). */
  transcriptLimit(session: Session): LimitReading | null;
  now(): number;
  newId?(): string;
  setTimer?(run: () => void, ms: number): { cancel(): void };
  log(line: string, level?: LogLevel): void;
}

/** A control request waiting for its answer. */
interface Waiting {
  resolve(envelope: Record<string, unknown>): void;
  reject(error: Error): void;
}

/** One launch of a structured session followed through the holder. */
export class Live {
  readonly reader = new StreamReader();
  tail: PipeTail | null = null;
  /** The replay is read: lines after it are new. */
  replayed = false;
  /** A stop, release or switch ends this launch, so its exit ends nothing. */
  expectExit = false;
  exited: { code: number | null; stderr: string } | null = null;
  /** Why open requests cannot be answered: the reattach `initialize` failed or missed its deadline. */
  uncertain: string | null = null;
  /** The state last sent to the flow. */
  sent: string | null = null;
  readonly controls = new Map<string, Waiting>();
  readonly waiters = new Set<() => void>();
  ackTimer: { cancel(): void } | null = null;
  /** A reattach or a gap whose `initialize` has neither answered nor failed: the lines read may lack the last task list. */
  recovering = false;
  /** It ran background tasks since it last read idle. */
  worked = false;
  /** Runs while an idle child waits `WAKE_MS` for the turn its last background task's end starts. */
  wakeTimer: { cancel(): void } | null = null;
  /** Commands the CLI accepted, which a sender waits for. */
  readonly acceptance = new Map<string, Array<(consumed: boolean | null) => void>>();
  /** Each API message's newest text not published yet, when a text was last published, and the timer that publishes what waits. */
  readonly texts = new Map<string, { blocks: string[]; command: string | null }>();
  textAt: number | null = null;
  textTimer: { cancel(): void } | null = null;
  /** Notes that follow texts waiting for the throttle, sent after them. */
  readonly notes: Array<{ text: string; after: string | null }> = [];
  /** Requests open when the operator saved the rules of another request's same suggestion set, whose cards say the rule may cover them. */
  readonly covered = new Set<string>();

  constructor(
    readonly sessionId: string,
    readonly launch: string,
    readonly holder: HolderAccess,
  ) {}

  /** Wakes everything waiting on a line, such as an interrupt's settlement. */
  wake(): void {
    for (const waiter of [...this.waiters]) waiter();
  }
}

/**
 * Structured Claude sessions as their processes run in the holder: one stdout tail per live launch, its stream reader, and the writes and control
 * requests Volant Code sends. It follows a launch from its start or, after a server restart, from the holder's kept lines, sending `initialize`
 * once the replay is read (D1); it acks the floor, sends the stream's turn states to the flow and ends a session whose process exited unexpectedly.
 */
export class StructuredSessions {
  readonly #lives = new Map<string, Live>();
  readonly #listeners = new Set<StreamListener>();
  #closed = false;

  constructor(private readonly ports: StructuredPorts) {}

  listen(listener: StreamListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The followed launch of the session; undefined while none is. */
  live(sessionId: string): Live | undefined {
    return this.#lives.get(sessionId);
  }

  /**
   * Follows the session's launch: a new one (`fresh`) from its first line, else from the holder's floor with a reattach `initialize` once the
   * replay is read. A launch already followed is kept; another launch of the session replaces it.
   */
  async follow(sessionId: string, launch: string, holder: HolderAccess, fresh: boolean): Promise<Live> {
    const known = this.#lives.get(sessionId);

    if (known !== undefined && known.launch === launch && known.tail !== null) {
      return known;
    }

    if (known !== undefined && known.launch !== launch) {
      this.drop(sessionId, 'The session was launched again.');
    }

    const live = known?.launch === launch ? known : new Live(sessionId, launch, holder);

    // A reattach cannot know what the CLI did while nobody followed it: no quiet point counts until its `initialize` answers idle or a later
    // `result` comes, and no replayed request takes an answer until that `initialize` says it is still pending (G-R).
    // Its lines are read on after the last one read, so a launch followed before loses none of its texts or tool calls.
    if (!fresh) {
      live.reader.gap(false);
      live.uncertain = CHECKING;
      live.recovering = true;
      live.worked ||= backgroundCounts(this.ports.session(sessionId)) !== null;
    }

    this.#lives.set(sessionId, live);

    live.tail = await holder.tail({
      session: sessionId,
      launch,
      after: null,
      onLine: (seq, line) => this.#line(live, seq, line),
      onGap: (first) => this.#gap(live, first),
      onReplayed: () => this.#replayed(live, fresh),
      onExit: (code, stderr) => this.#exit(live, code, stderr),
      onClose: (error) => {
        if (this.#lives.get(sessionId) === live) {
          live.tail = null;

          if (error !== null && !this.#closed) this.ports.log(`session ${sessionId}: its stream from the terminal host closed: ${error.message}`, 'warn');
        }
      },
    });

    return live;
  }

  /**
   * Follows each active structured session the holder runs under its stored launch that is not followed yet, as after a server restart; a
   * session in a switch is left to the switch.
   */
  async reattach(sessions: readonly Session[]): Promise<void> {
    const wanted = sessions.filter((session) => session.state !== 'starting' && session.state !== 'ended' && session.launchId != null && heldOf(session)?.mode === 'structured' && heldOf(session)?.switching === undefined);
    const missing = wanted.filter((session) => this.#lives.get(session.id)?.launch !== session.launchId || this.#lives.get(session.id)?.tail === null);

    if (missing.length === 0 || this.#closed) {
      return;
    }

    const found = await this.ports.holder(false);

    if (!('holder' in found)) {
      return;
    }

    for (const session of missing) {
      try {
        await this.follow(session.id, session.launchId!, found.holder, false);
      } catch (error) {
        this.ports.log(`session ${session.id}: following its structured process failed: ${(error as Error).message}`, 'warn');
      }
    }
  }

  /**
   * Stops following the session; its process keeps running and its lines stay kept above the floor. `ended`: why its launch is over, which ends
   * its open permission requests `gone`.
   */
  drop(sessionId: string, ended?: string): void {
    const live = this.#lives.get(sessionId);

    if (live === undefined) {
      return;
    }

    this.#lives.delete(sessionId);

    if (ended !== undefined && !this.#closed) {
      for (const request of live.reader.open()) this.#ended(live, request, { how: 'gone', why: ended });
    }

    live.ackTimer?.cancel();
    live.wakeTimer?.cancel();
    live.textTimer?.cancel();
    live.textTimer = null;
    live.texts.clear();
    live.tail?.close();

    // A note that waited for a text is still said.
    for (const note of live.notes.splice(0)) for (const listener of this.#listeners) listener.note(sessionId, note.text, note.after);

    // Its running tool is no longer known.
    if (live.replayed && live.reader.activity() !== null && !this.#closed) for (const listener of this.#listeners) listener.activity(sessionId);

    live.tail = null;

    for (const waiting of live.controls.values()) waiting.reject(new Error('The session is no longer followed.'));
    live.controls.clear();
    for (const waiters of live.acceptance.values()) for (const waiter of waiters) waiter(null);
    live.acceptance.clear();
    live.wake();
  }

  close(): void {
    this.#closed = true;

    for (const id of [...this.#lives.keys()]) this.drop(id);
  }

  /** Writes one JSON line to the launch's stdin; rejects with the holder's error. */
  async write(live: Live, line: object): Promise<void> {
    await live.holder.writePipe(live.sessionId, live.launch, `${JSON.stringify(line)}\n`);
  }

  /**
   * Sends a control request and resolves its answer's envelope; rejects past `deadlineMs`, when its outcome is unknown. `before` hears its ID
   * before it is written, so its answer is never read before the caller knows it.
   */
  async control(live: Live, request: Record<string, unknown>, deadlineMs = CONTROL_MS, before?: (requestId: string) => void): Promise<Record<string, unknown>> {
    const requestId = this.ports.newId?.() ?? randomUUID();
    const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = this.#timer(() => {
        live.controls.delete(requestId);
        reject(new Error(`Claude did not answer ${String(request['subtype'])} within ${deadlineMs / 1000} seconds; its outcome is unknown.`));
      }, deadlineMs);

      live.controls.set(requestId, {
        resolve: (envelope) => {
          timer.cancel();
          resolve(envelope);
        },
        reject: (error) => {
          timer.cancel();
          reject(error);
        },
      });
    });

    before?.(requestId);

    try {
      await this.write(live, { type: 'control_request', request_id: requestId, request });
    } catch (error) {
      live.controls.get(requestId)?.reject(error as Error);
      live.controls.delete(requestId);
    }

    return answer;
  }

  /** Waits until `done()` holds after a line, or rejects with `why` past `ms`. */
  until(live: Live, done: () => boolean, ms: number, why: string): Promise<void> {
    if (done()) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const check = () => {
        if (done()) {
          finish();
          resolve();
        } else if (this.#lives.get(live.sessionId) !== live) {
          finish();
          reject(new Error('The session is no longer followed.'));
        }
      };
      const timer = this.#timer(() => {
        finish();
        reject(new Error(why));
      }, ms);
      const finish = () => {
        timer.cancel();
        live.waiters.delete(check);
      };

      live.waiters.add(check);
    });
  }

  /** Waits until the CLI accepts the command `uuid`: true once consumed, false when queued, null when the session is no longer followed or `ms` passed. */
  accepted(live: Live, uuid: string, ms: number): Promise<boolean | null> {
    const command = live.reader.commands.get(uuid);

    if (command !== undefined) {
      return Promise.resolve(command.consumed);
    }

    return new Promise((resolve) => {
      const timer = this.#timer(() => done(null), ms);
      const done = (consumed: boolean | null) => {
        timer.cancel();
        const list = live.acceptance.get(uuid)?.filter((one) => one !== done) ?? [];

        if (list.length === 0) live.acceptance.delete(uuid);
        else live.acceptance.set(uuid, list);

        resolve(consumed);
      };

      live.acceptance.set(uuid, [...(live.acceptance.get(uuid) ?? []), done]);
    });
  }

  /**
   * Whether the session's followed launch is at a quiet point its idle time may end it at: no turn, request, queued message, unsettled interrupt
   * or background work its stream shows, with no lines missed.
   */
  quiet(sessionId: string): boolean {
    const live = this.#lives.get(sessionId);

    return live !== undefined && live.tail !== null && live.reader.busy() === null && live.reader.background.length === 0 && live.reader.crons === 0;
  }

  /** Whether the background tasks the session's followed launch shows still run, which start another turn as they finish. */
  backgroundWork(sessionId: string): boolean {
    return (this.#lives.get(sessionId)?.reader.background.length ?? 0) > 0;
  }

  /** The turn state the stream of the session's launch `launch` shows, or null when it is not followed or shows none yet. */
  stateOf(sessionId: string, launch: string | null): { state: LiveState; detail: string | null } | null {
    const live = this.#lives.get(sessionId);

    return live === undefined || live.launch !== launch || !live.replayed ? null : this.#shown(live, this.ports.session(sessionId));
  }

  /**
   * The state the session shows: its stream's, except that an idle child whose background work runs, or may still start a turn (`WAKE_MS`), reads
   * `running` with it, as a terminal session does, so its result and its parent's work item wait. While `initialize` has not answered, a child
   * keeps its stored state.
   */
  #shown(live: Live, session: Session | null): { state: LiveState; detail: string | null } | null {
    const { state, background } = live.reader;

    if (state?.state !== 'idle' || session?.kind !== 'child') {
      return state;
    }

    if (live.recovering && (session.state === 'running' || session.state === 'waiting')) {
      return { state: session.state, detail: session.stateDetail };
    }

    return background.length > 0 ? { state: 'running', detail: backgroundTasks(background) } : live.worked ? { state: 'running', detail: BACKGROUND_DETAIL } : state;
  }

  /** Starts the wait of an idle session whose background work ended, and ends it once a turn or a task runs. */
  #awaitWake(live: Live): void {
    const ended = live.reader.state?.state === 'idle' && live.reader.background.length === 0 && live.worked && !live.recovering;

    if (!ended && live.wakeTimer !== null) {
      live.wakeTimer.cancel();
      live.wakeTimer = null;
      // Once the awaited turn came, its own end reads idle at once, unless a task runs again. A recovery alone waits again after its answer.
      if (live.reader.state?.state !== 'idle') live.worked = live.reader.background.length > 0;
    } else if (ended && live.wakeTimer === null) {
      live.wakeTimer = this.#timer(() => {
        live.wakeTimer = null;
        live.worked = false;

        if (this.#lives.get(live.sessionId) === live) this.#publish(live);
      }, WAKE_MS);
    }
  }

  /** A stop, release or switch ends the launch: its exit ends nothing. */
  expectExit(sessionId: string, launch: string): void {
    const live = this.#lives.get(sessionId);

    if (live?.launch === launch) {
      live.expectExit = true;
    }
  }

  /** Volant Code changed what the launch shows, as by an answer or an interrupt: the page's requests and the session's state follow. */
  changed(live: Live): void {
    for (const listener of this.#listeners) listener.requests();
    this.#publish(live);
  }

  /** What the running turn of the session's launch `launch` does now, such as the tool it runs; null when not known. */
  activity(sessionId: string, launch: string | null): string | null {
    const live = this.#lives.get(sessionId);

    return live === undefined || live.launch !== launch || !live.replayed ? null : live.reader.activity();
  }

  /** The subagents the session's launch `launch` shows working; none while it is not followed. */
  runningAgents(sessionId: string, launch: string | null): ClaudeRunning {
    const live = this.#lives.get(sessionId);

    return live === undefined || live.launch !== launch ? NOTHING_RUNNING : live.reader.runningAgents();
  }

  /** The session's open requests, why they cannot be answered, if so, its subagents' labels and the requests a saved rule may cover. */
  requests(sessionId: string, launch: string | null): { open: ToolRequest[]; uncertain: string | null; agents: ReadonlyMap<string, string>; covered: ReadonlySet<string> } {
    const live = this.#lives.get(sessionId);

    return live === undefined || live.launch !== launch ? { open: [], uncertain: null, agents: new Map(), covered: new Set() } : { open: live.reader.open(), uncertain: live.uncertain, agents: live.reader.agents, covered: live.covered };
  }

  /**
   * An answer's write ended: the end read during it is reported now when nothing was written, or when it was a cancel or the process's end, which
   * Claude had before it read the answer; that end is returned, so the answer is not noted too.
   */
  answered(live: Live, request: ToolRequest, written: boolean): PermissionEnd | null {
    const deferred = request.deferred ?? null;

    request.answering = false;
    delete request.deferred;

    if (written) {
      request.ended = true;
    }

    if (deferred === null || (written && deferred.how !== 'withdrawn' && deferred.how !== 'gone')) {
      return null;
    }

    request.ended = false;
    this.#ended(live, request, deferred);
    return deferred;
  }

  /** Reports a request's end to the listeners, once: the reader marks it reported. One read while its answer is written waits for the write. */
  #ended(live: Live, request: ToolRequest, end: PermissionEnd): void {
    if (request.ended === true || request.toolName === 'AskUserQuestion') {
      return;
    }

    if (request.answering === true) {
      request.deferred ??= end;
      return;
    }

    request.ended = true;
    for (const listener of this.#listeners) listener.permissionEnded(live.sessionId, live.launch, request, end);
  }

  #line(live: Live, seq: number, line: string): void {
    // A tail opened again for the same launch replays from the floor: lines already read are not read twice.
    if (this.#lives.get(live.sessionId) !== live || seq <= live.reader.last) {
      return;
    }

    const changes = live.reader.line(seq, line);

    live.worked ||= live.reader.background.length > 0;

    if (changes.some((change) => change.type === 'requests')) for (const request of live.reader.open()) request.at ??= this.ports.now();

    for (const change of changes) {
      this.#change(live, change);
    }

    if (live.replayed) {
      this.#publish(live);
    }

    this.#ack(live);
    live.wake();
  }

  #change(live: Live, change: StreamChange): void {
    switch (change.type) {
      case 'accepted':
        for (const waiter of live.acceptance.get(change.uuid) ?? []) waiter(change.consumed);
        for (const listener of this.#listeners) listener.accepted(live.sessionId, change.uuid, change.consumed);
        break;
      case 'dropped':
        for (const listener of this.#listeners) listener.dropped(live.sessionId, change.uuid);
        break;
      case 'requests':
        if (live.reader.open().length === 0) live.uncertain = null;
        for (const listener of this.#listeners) listener.requests();
        break;
      case 'control': {
        const waiting = live.controls.get(change.requestId);

        live.controls.delete(change.requestId);
        waiting?.resolve(change.envelope);
        break;
      }
      case 'result':
        // The note follows the interrupted reply's text, which may still wait for the throttle.
        if (change.interrupted && live.textTimer !== null) {
          live.notes.push({ text: 'Interrupted.', after: change.marker });
        } else if (change.interrupted) {
          for (const listener of this.#listeners) listener.note(live.sessionId, 'Interrupted.', change.marker);
        }

        break;
      case 'mcp-failed':
        for (const listener of this.#listeners) listener.mcpFailed(live.sessionId, live.launch, change.server);
        break;
      case 'block':
        for (const listener of this.#listeners) listener.finished(live.sessionId, change.messageId, change.text);
        break;
      case 'replayed':
        break;
      case 'unknown':
        auditShape(this.ports.log, 'claude', change.shape, STREAM_READ, STREAM_IGNORED, live.reader.version);
        break;
      case 'unsupported':
        // Answered at once, so the CLI goes on instead of waiting; a request replayed after a restart may get a second answer.
        this.ports.log(`session ${live.sessionId}: Claude sent control request ${change.subtype}, which Volant Code answers as unsupported`, 'warn');
        void this.write(live, { type: 'control_response', response: { subtype: 'error', request_id: change.requestId, error: `Unsupported control request subtype: ${change.subtype}` } }).catch((error: unknown) =>
          this.ports.log(`session ${live.sessionId}: answering its ${change.subtype} control request failed: ${(error as Error).message}`, 'warn'),
        );
        break;
      case 'ended': {
        const request = live.reader.requests.get(change.requestId);

        if (request !== undefined) for (const listener of this.#listeners) listener.permissionEnded(live.sessionId, live.launch, request, change.end);
        break;
      }
      case 'text':
        live.texts.set(change.messageId, { blocks: change.blocks, command: change.command });

        if (live.replayed && (live.textAt === null || this.ports.now() - live.textAt >= LIVE_TEXT_MS)) {
          this.#publishTexts(live);
        } else if (live.replayed && live.textTimer === null) {
          live.textTimer = this.#timer(() => {
            live.textTimer = null;
            this.#publishTexts(live);
          }, LIVE_TEXT_MS - (this.ports.now() - live.textAt!));
        }

        break;
      case 'activity':
        if (live.replayed) for (const listener of this.#listeners) listener.activity(live.sessionId);
        break;
    }
  }

  /** Publishes the newest text of each API message that waits, unless the launch is no longer followed. */
  #publishTexts(live: Live): void {
    live.textTimer?.cancel();
    live.textTimer = null;

    if (this.#lives.get(live.sessionId) !== live) {
      return;
    }

    const texts = [...live.texts];
    const notes = live.notes.splice(0);

    live.texts.clear();

    if (texts.length > 0) {
      live.textAt = this.ports.now();
    }

    for (const [messageId, { blocks, command }] of texts) {
      for (const listener of this.#listeners) listener.text(live.sessionId, messageId, blocks, command);
    }

    for (const note of notes) {
      for (const listener of this.#listeners) listener.note(live.sessionId, note.text, note.after);
    }
  }

  /** The replay is read. A reattach asks `initialize` for the pending requests and the turn state (D1); only its failure leaves requests uncertain. */
  #replayed(live: Live, fresh: boolean): void {
    live.replayed = true;
    // What the replay showed: each message's newest text once, and the running tool.
    this.#publishTexts(live);
    for (const listener of this.#listeners) listener.activity(live.sessionId);

    if (fresh) {
      this.#publish(live);
      return;
    }

    void this.#initialize(live);
  }

  async #initialize(live: Live): Promise<void> {
    live.uncertain = CHECKING;
    live.recovering = true;
    live.reader.recovered = null;

    try {
      // The answer is read in stream order with the lines around it, so it never overwrites a newer request or result (§5.1 step 5).
      await this.control(live, { subtype: 'initialize' }, CONTROL_MS, (requestId) => live.reader.recovering(requestId));

      if (this.#lives.get(live.sessionId) !== live) return;

      if (live.reader.recovered !== true) {
        throw new Error('Claude answered without its pending requests.');
      }

      live.uncertain = null;
    } catch (error) {
      if (this.#lives.get(live.sessionId) !== live) return;
      live.uncertain = MISSED;
      this.ports.log(`session ${live.sessionId}: the reattach initialize failed, so its open requests are uncertain: ${(error as Error).message}`, 'warn');

      if (live.reader.unsettled().length > 0 || live.reader.needsEvidence) {
        for (const listener of this.#listeners) listener.note(live.sessionId, MISSED, null);
      }
    }

    live.recovering = false;
    for (const listener of this.#listeners) listener.requests();
    this.#publish(live);
    live.wake();
  }

  /** Lines above the floor were dropped: recovery takes `initialize` again before any quiet point counts (§5.1 step 6). */
  #gap(live: Live, first: number): void {
    this.ports.log(`session ${live.sessionId}: the terminal host dropped its lines before ${first}`, 'warn');
    live.reader.gap();

    if (live.replayed) {
      void this.#initialize(live);
    }
  }

  /** Sends the stream's state when it changed, with the transcript's limit for a turn that ended at one. */
  #publish(live: Live): void {
    this.#awaitWake(live);

    const session = this.ports.session(live.sessionId);
    const state = this.#shown(live, session);

    // A starting or ended session takes its state from its start or resume; the next roster read gives it the stream's (`stateOf`).
    if (session === null || state === null || session.launchId !== live.launch || heldOf(session)?.switching !== undefined || session.state === 'starting' || session.state === 'ended') {
      return;
    }

    const key = `${state.state} ${state.detail ?? ''}`;

    if (key === live.sent && session.state === state.state && session.stateDetail === state.detail) {
      return;
    }

    live.sent = key;

    if (session.state === state.state && session.stateDetail === state.detail) {
      return;
    }

    const limit = rateLimited(state) ? (this.ports.transcriptLimit(session) ?? UNREAD_LIMIT) : null;

    this.ports.send({ type: 'state-observed', sessionId: live.sessionId, launchId: live.launch, state: state.state, detail: state.detail, ...(limit === null ? {} : { limit: { ...limit, cli: false } }) });
  }

  #ack(live: Live): void {
    if (live.ackTimer !== null || live.reader.floor() <= live.reader.acked) {
      return;
    }

    live.ackTimer = this.#timer(() => {
      live.ackTimer = null;

      const floor = live.reader.floor();

      if (floor <= live.reader.acked || this.#lives.get(live.sessionId) !== live) {
        return;
      }

      live.holder.ack(live.sessionId, live.launch, floor).then(
        () => {
          live.reader.acked = Math.max(live.reader.acked, floor);
        },
        (error: Error) => this.ports.log(`session ${live.sessionId}: acking its lines failed: ${error.message}`, 'debug'),
      );
    }, ACK_MS);
  }

  /** The launch exited: unexpected, it ends the session with the exit code and the stderr tail (§9). */
  #exit(live: Live, code: number | null, stderr: string): void {
    live.exited = { code, stderr };

    for (const waiting of live.controls.values()) waiting.reject(new Error(`Claude exited with code ${String(code)}.`));
    live.controls.clear();
    live.wake();

    const session = this.ports.session(live.sessionId);

    if (this.#lives.get(live.sessionId) === live) {
      this.drop(live.sessionId, PROCESS_ENDED);
    }

    if (session === null || live.expectExit || session.launchId !== live.launch || session.state === 'ended' || session.state === 'starting' || heldOf(session)?.switching !== undefined || this.ports.ending(live.sessionId)) {
      return;
    }

    const tail = stderr.trim().split('\n').slice(-5).join('\n');
    const cause = `Claude exited with code ${String(code)}${tail === '' ? '.' : `: ${tail}`}`;

    this.ports.log(`session ${live.sessionId} ended: ${cause}`);
    this.ports.send({ type: 'session-ended', sessionId: live.sessionId, launchId: live.launch, cause });
  }

  #timer(run: () => void, ms: number): { cancel(): void } {
    if (this.ports.setTimer !== undefined) {
      return this.ports.setTimer(run, ms);
    }

    const timer = setTimeout(run, ms);

    timer.unref?.();
    return { cancel: () => clearTimeout(timer) };
  }
}
