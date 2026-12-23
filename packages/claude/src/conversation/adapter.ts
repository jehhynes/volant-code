import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSession } from '@volant/domain/sources/builtInSources';
import { seconds } from '@volant/core/log';
import { isSessionName } from '@volant/domain/transitions/sessionStart';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Session, Ticket, WorkItem } from '@volant/domain/model';
import type { ConversationAdapter, ConversationChanged, ConversationPorts, ConversationStore, DeliveryOutcome, HeldInput, ModelSwitch, ModelSwitching, PermissionRequests, ReadHeldScreen, RecordCall, ResolveGuard, SendGuard, SessionLog, TerminalPrompts } from '@volant/domain/contract/conversation';
import type { TerminalPermissions } from '../terminal/permissions.js';
import type { TerminalTools } from '../terminal/tools.js';
import { recordCalls } from '../transcript/tools.js';
import type { ContextDetails, ContextView, SlashCommand } from '@volant/shared/routes/sessionRoutes';
import { interruptTurn, joinMessages, SessionInput, stepsText, terminalText } from '../terminal/input.js';
import type { InputSteps, InterruptIo } from '../terminal/input.js';
import { typeCommands } from '../terminal/command.js';
import { promptInput, readDialog, readPermissionDialog, readPrompt, samePrompt, screenRows } from '../terminal/prompt.js';
import { readSnapshot, SNAPSHOT_SCROLLBACK } from '../terminal/screen.js';
import { SessionCommands } from '../transcript/commands.js';
import { isInterruption } from '../transcript/transcript.js';
import { TranscriptContext, transcriptDetails } from '../transcript/context.js';
import type { ClaudeTranscripts, TranscriptCursor, TranscriptFile, TranscriptLine } from '../transcript/file.js';
import { launchKey, SessionConversation } from './conversation.js';
import { isHeld, isStructured } from '../sessions/record.js';
import type { StructuredSessions } from '../structured/live.js';
import { CHECKING } from '../structured/live.js';
import type { StructuredInput } from '../structured/input.js';
import { answerLine, isQuestion, lastingKey, nativeRequest, permissionLine, permissionRequest, decisionKind } from '../structured/requests.js';
import type { ToolRequest } from '../structured/stream.js';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';
import type { PermissionAnswer, PermissionRequest } from '@volant/domain/contract/permission';
import { writeSteps } from '@volant/domain/harnesses/sessionWrites';
import type { StagedOutcome } from '@volant/domain/harnesses/sessionWrites';
import { answerRefusal, reasonRefusal } from '@volant/domain/conversation/permissions';

const SCREEN_AFTER_MS = 5_000;
const RESTARTED = 'The server restarted while the message was being typed and could not read its input box: check the terminal before sending it again.';
const RESTARTED_UNTYPED = 'The server restarted before typing the message. Send it again.';
/** How often, and how many times, a turn end waits for Claude Code to write the turn's last lines. */
const TURN_END_POLL_MS = 50;
const TURN_END_TRIES = 40;
/** How much of a transcript's end the first turn-end check reads. */
const TURN_TAIL_BYTES = 256 * 1024;
/**
 * How many sessions a poll reads at once: the holder takes 15 ms or more for each busy session's screen, so 30 read one after another took
 * 450 ms or more.
 */
const POLL_READS = 4;
/** The name given in Claude Code (`/rename`) read since the last read ended, and the name last heard. */
interface TitleRead {
  cursor: TranscriptCursor;
  manual: string | null;
  last: string | null;
}

/** A session's reads: its conversation and, for its current Claude session ID, the transcript file, its titles and where its turn is. */
interface Reader {
  conversation: SessionConversation;
  workItemId: number;
  lastBusy: number;
  rev: number | null;
  nativeSessionId: string | null;
  file: TranscriptFile | null;
  title?: TitleRead;
  /** Read from the transcript's tail; `inTurn` when the lines read so far end inside a turn. */
  turn?: { cursor: TranscriptCursor; inTurn: boolean };
  /** Whether the last bounded batch left lines to read. */
  more?: boolean;
  /** Why the conversation's last transcript read failed, logged once. */
  readError?: string;
}


/** What Claude's adapter reaches of the server. */
export interface ClaudeConversationDeps {
  store: Pick<ConversationPorts['store'], 'sessions' | 'work'> & { conversations: ConversationStore };
  /** The server's log of a session's conversation, which publishes the replies the session's reader finds. */
  sessionLog(session: Session): SessionLog;
  /** Claude's transcripts, shared with the parts of the harness that also read them. */
  transcripts: Pick<ClaudeTranscripts, 'file'>;
  /** Claude's global config, whose theme says whether inline code is palette blue. */
  claudeConfig: string;
  screen: ReadHeldScreen;
  input: HeldInput;
  now(): number;
  /** Waits between screen reads while a message is typed; a timer by default. */
  sleep?(ms: number): Promise<void>;
  newId(): string;
  /** Hears a name given the session in Claude Code. */
  harnessTitle?(workItemId: number, title: string, sessionId: string): void;
  /** A message counted as sent that its structured leg dropped before Claude took it. */
  undelivered?(messageId: string, error: string): void;
  /** What a session's readers saw of a message the server sent, from which the server settles its delivery. */
  delivery: ConversationPorts['delivery'];
  /** What the page shows of a session from the adapter changed: its native requests or its activity. */
  viewChanged?(calls?: string): void;
  /** Structured legs: their streams and what writes to them. */
  structured?: { sessions: StructuredSessions; input: StructuredInput };
  /** Terminal launches' permission requests (design §5), whose ends it notes through `permissionEnded`. */
  terminalPermissions?: TerminalPermissions;
  /** Terminal launches' running tool calls, from their tools logs. */
  terminalTools?: Pick<TerminalTools, 'read' | 'activity' | 'forget'>;
  permissionEnded?: ConversationPorts['permissionEnded'];
  /** A switch of a session's model or effort that Claude took: the server records it. */
  modelSwitched?: ConversationPorts['modelSwitched'];
  log(line: string, level?: LogLevel): void;
}

/** Why a queued message a structured leg canceled before Claude took it was not sent (G-D). */
export const DROPPED = 'Claude dropped this message before reading it, as a Stop does with queued messages. Send it again.';

/** A sent message slower than this, from its queueing to its outcome, gets a warning in the server log. */
export const SLOW_SEND_MS = 3_000;

/**
 * The server log's line for a sent message (operator decision 2026-11-25): a warning when it took over `SLOW_SEND_MS` or its text was not seen in
 * the input box, else a debug line, since the conversation already shows each message.
 */
export function sentLine(steps: InputSteps, now: number): { line: string; level: LogLevel } {
  const total = now - steps.queuedAt;
  const recorded = steps.enterAt === null || steps.confirmedAt === null ? null : steps.confirmedAt - steps.enterAt;

  if (total > SLOW_SEND_MS) {
    return { line: `message sent, but slowly (${seconds(total)}; ${recorded === null ? "Claude Code's transcript has not shown it yet" : `Claude Code took ${seconds(recorded)} to record it`})`, level: 'warn' };
  }

  if (steps.echoAt === null) {
    return { line: 'message sent, but its text was not seen in the input box', level: 'warn' };
  }

  return { line: `message sent in ${seconds(total)}`, level: 'debug' };
}

/** Claude's transcript, screen and guarded terminal input, isolated from the shared conversation service. */
export class ClaudeConversationAdapter implements ConversationAdapter {
  readonly #readers = new Map<string, Reader>();
  /** A terminal launch's permission requests, as cards the page answers by the keys the server presses (design §5, §6.2). */
  readonly permissions?: PermissionRequests;
  readonly #inputs = new Map<string, SessionInput>();
  readonly #commands = new Map<string, SessionCommands>();
  /** Each shown session's context reading. */
  readonly #contexts = new Map<string, TranscriptContext>();
  readonly #ansiTheme: boolean;
  #closed = false;
  constructor(private readonly deps: ClaudeConversationDeps, private readonly changed: ConversationChanged) {
    this.#ansiTheme = ansiTheme(deps.claudeConfig);
    const ended = deps.permissionEnded;

    if (ended !== undefined) deps.terminalPermissions?.listen((sessionId, request, end) => ended(sessionId, request, end), () => deps.viewChanged?.());
    if (deps.terminalPermissions !== undefined || deps.structured !== undefined) this.permissions = this.#permissions(deps.terminalPermissions);
    deps.structured?.sessions.listen({
      accepted: (sessionId, uuid) => this.#withReader(sessionId, (reader) => reader.conversation.accept(`m-${uuid}`)),
      dropped: (sessionId, uuid) => {
        const message = deps.store.conversations.message(`m-${uuid}`);

        // A message its transcript line shows Claude received keeps that receipt.
        if (message !== null && message.sessionId === sessionId && message.transcriptUuid === null) deps.undelivered?.(message.id, DROPPED);
      },
      requests: () => deps.viewChanged?.(),
      activity: (sessionId) => deps.viewChanged?.(sessionId),
      text: (sessionId, messageId, blocks, command) => this.#withReader(sessionId, (reader) => reader.conversation.stream(messageId, blocks, command)),
      finished: (sessionId, _messageId, text) => this.#withReader(sessionId, (reader) => reader.conversation.finished(text)),
      note: (sessionId, text, after) => this.#withReader(sessionId, (reader) => reader.conversation.note(text, after)),
      mcpFailed: (sessionId, launch, server) => this.#withReader(sessionId, (reader) => reader.conversation.note(`Claude Code could not start the MCP server ${server}.`, null, launchKey(sessionId, launch, `mcp ${server}`))),
      permissionEnded: (sessionId, launch, request, end) => {
        if (!this.#closed) ended?.(sessionId, this.#card(sessionId, launch, request, null), end);
      },
    });
  }
  /** Runs `use` with the reader of a stored session. */
  #withReader(sessionId: string, use: (reader: Reader) => void): void {
    const session = this.deps.store.sessions.session(sessionId);

    if (session !== null && !this.#closed) use(this.#reader(session));
  }
  /** Structured legs' open questions as the page's cards (§8); their permission requests are permission cards. */
  requests(session: Session): NativeRequest[] {
    const structured = this.deps.structured;

    if (structured === undefined || !isStructured(session)) return [];
    const { open, uncertain } = structured.sessions.requests(session.id, session.launchId ?? null);

    return open.filter(isQuestion).map((request) => nativeRequest(request, request.unknown ?? uncertain));
  }
  /** A structured request as its permission card, with what its launch knows of its subagents and saved rules. */
  #card(sessionId: string, launch: string, request: ToolRequest, uncertain: string | null): PermissionRequest {
    const { agents, covered } = this.deps.structured!.sessions.requests(sessionId, launch);

    return permissionRequest(request, launch, request.at ?? this.deps.now(), { agents, covered, uncertain });
  }
  /** A structured leg's open permission requests as cards, oldest first. */
  #structuredCards(session: Session): PermissionRequest[] {
    const structured = this.deps.structured;
    const launch = session.launchId ?? null;

    if (structured === undefined || launch === null || session.state === 'ended') return [];
    const { open, uncertain } = structured.sessions.requests(session.id, launch);

    return open.filter((request) => !isQuestion(request)).map((request) => this.#card(session.id, launch, request, request.unknown ?? uncertain));
  }
  /**
   * Writes the operator's answer to a structured permission request (design §6.1) under the server's reservation, after checking it against the
   * card; notes its end as answered from `from`, unless Claude withdrew it during the write, and marks the other open cards of a set it saved.
   */
  async #answerStructured(session: Session, id: string, answer: PermissionAnswer, from: string, check: () => string | null): Promise<void> {
    const structured = this.deps.structured!;
    const card = this.#structuredCards(session).find((one) => one.id === id);
    const refusal = answerRefusal(card, answer);

    if (refusal !== null) throw new Error(refusal);
    const why = check();

    if (why !== null) throw new Error(why);
    const launch = session.launchId!;
    const { request, superseded } = await structured.input.answer(session, id.slice(launch.length + 1), (asked) => permissionLine(asked, answer));
    const kind = decisionKind(request, answer.decision);
    const key = lastingKey(request);
    const live = structured.sessions.live(session.id);

    // Only requests already open may be covered; one Claude asks after the rule was saved is its own.
    if (kind === 'allow-always' && key !== null && live !== undefined) for (const other of live.reader.open()) if (lastingKey(other) === key) live.covered.add(other.requestId);
    if (superseded === null) this.deps.permissionEnded?.(session.id, card!, { how: 'answered', kind, from });
    this.deps.viewChanged?.();
  }
  /**
   * What the session's running turn does now: the tool calls it runs, from a structured leg's stream or a terminal launch's tools log, for its
   * current launch.
   */
  activity(session: Session): string | null {
    if (isStructured(session)) return this.deps.structured === undefined ? null : this.deps.structured.sessions.activity(session.id, session.launchId ?? null);
    return isHeld(session) && session.launchId != null ? (this.deps.terminalTools?.activity(session.id, session.launchId) ?? null) : null;
  }
  /** The session's tool calls, read from the transcript of its current Claude session ID; null while it has none. */
  async toolCalls(session: Session): Promise<RecordCall[] | null> {
    const file = this.#transcript(session);

    return file === null ? null : recordCalls(file.path);
  }
  async answer(session: Session, id: string, answer: unknown): Promise<void> {
    if (this.deps.structured === undefined || !isStructured(session)) throw new Error('Answer it in the terminal.');
    await this.deps.structured.input.answer(session, id, (request) => answerLine(request, answer));
  }
  /** A structured leg ends its turn with an `interrupt` control request; a terminal one with one Esc (`interruptTurn`). */
  interrupt(session: Session, guard: ResolveGuard): Promise<string | null> {
    if (isStructured(session)) return this.deps.structured === undefined ? Promise.resolve('This session has no turn to interrupt.') : this.deps.structured.input.interrupt(session, guard);
    return interruptTurn(this.#keys(session, guard));
  }
  /** What writes keys to a terminal session under the server's input reservation: its screen and the holder's revision-checked write. */
  #keys(session: Session, guard: ResolveGuard): InterruptIo {
    return {
      snapshot: () => this.deps.screen(session.id, 0).catch(() => null),
      write: (data, rev) => this.deps.input.write(session.id, data, rev),
      check: () => guard.check(),
      reserve: () => guard.reserve(),
      now: this.deps.now,
      sleep: (ms) => this.#sleep(ms),
    };
  }
  /**
   * A structured session switches its model and effort with control requests (M192); a terminal one by typing `/model <id>` and `/effort <level>`
   * in its console (`typeCommands`), which saves Claude Code's defaults for new sessions as typed there, `/effort max` excepted (operator decision 2026-12-18).
   * Claude has no speed to switch.
   */
  readonly permissionsConfig: NonNullable<ConversationAdapter['permissionsConfig']> = {
    current: (session) => this.deps.structured?.input.permissionMode(session) ?? null,
    switch: async (session, mode) => {
      if (this.deps.structured === undefined) throw new Error('Claude is reconnecting. Try again once the session is ready.');
      await this.deps.structured.input.setPermissionMode(session, mode);
    },
  };

  readonly models: ModelSwitching = {
    switches: () => ({ model: true, effort: true, speed: false }),
    // A transcript shows a switch only after the next turn, so the record holds where it names a model. A session an older build started on
    // Claude's own model, in either mode, records none: it runs the model and effort its transcript's turns show, or an effort switched since.
    running: (session) => {
      if (session.launched != null) return null;

      this.context(session);

      const ran = this.#contexts.get(session.id)?.ran ?? { model: null, effort: null };

      return { model: ran.model, effort: session.effort ?? ran.effort, speed: null };
    },
    switch: async (session, to, guard) => {
      if (isStructured(session)) {
        if (this.deps.structured === undefined) throw new Error('This session switches no model here.');
        await this.deps.structured.input.switchModel(session, to, guard, (applied, resolved) => this.deps.modelSwitched?.(session.id, session.launchId ?? null, applied, resolved));
        return;
      }

      const { model, effort } = to;
      // `/model` keeps the session's effort; a model that takes none ignores it.
      const steps = [
        ...(model === undefined ? [] : [{ command: `/model ${model.id}`, took: (reply: string) => reply.startsWith('Set model to ') }]),
        ...(typeof effort !== 'string' ? [] : [{ command: `/effort ${effort}`, took: (reply: string) => reply.startsWith(`Set effort level to ${effort} (`) }]),
      ];
      const { took, why } = await typeCommands(steps, this.#keys(session, guard), () => this.#transcript(session));
      const applied: ModelSwitch = { ...(model !== undefined && took > 0 ? { model } : {}), ...(effort !== undefined && took === steps.length ? { effort } : {}) };

      if (Object.keys(applied).length > 0) this.deps.modelSwitched?.(session.id, session.launchId ?? null, applied, null);
      if (why !== null) throw new Error(why);
    },
  };
  supports(session: Session): boolean { return isHeld(session); }
  /**
   * Claude Code's input box takes messages pasted together as one text, each as its terminal types it (`terminalText`); one alone is as its send
   * passed it, which keeps a slash command's `/`.
   */
  joinMessages(messages: readonly ConversationMessage[]): string { return messages.length === 1 ? terminalText(messages[0]!) : joinMessages(messages.map(terminalText)); }
  /** A terminal session's screen as an answer reads it, with the permission dialog it shows. */
  #answerRead(session: Session) {
    return async () => {
      const snapshot = await this.deps.screen(session.id, 0).catch(() => null);

      if (snapshot === null) return null;
      const rows = await screenRows(snapshot);

      return { rows, rev: snapshot.rev, keyAt: snapshot.keyAt, dialog: readPermissionDialog(rows, this.deps.now()) };
    };
  }
  /** Permission requests: a structured leg's from its stream, answered by a `control_response`; a terminal launch's from its tracker, by keys. */
  #permissions(tracker: TerminalPermissions | undefined): PermissionRequests {
    return {
      open: (session) => (isStructured(session) ? this.#structuredCards(session) : (tracker?.cards(session) ?? [])),
      blocker: (session) => {
        if (!isStructured(session)) return tracker?.blocker(session) ?? null;
        // Any open permission request holds a structured leg's messages, which Claude would otherwise queue behind it.
        const first = this.#structuredCards(session)[0];

        return first === undefined ? null : { requestId: first.id };
      },
      // A structured leg's requests are known once its launch is followed again and the reattach `initialize` said which are pending; a terminal
      // launch's are read from its log.
      ready: (session) => {
        if (!isStructured(session) || this.deps.structured === undefined || session.state === 'starting' || session.state === 'ended') return true;
        const live = this.deps.structured.sessions.live(session.id);

        return live !== undefined && live.launch === session.launchId && live.replayed && live.uncertain !== CHECKING;
      },
      answer: (session, id, answer, from, guard) => {
        if (isStructured(session)) return this.deps.structured === undefined ? Promise.reject(new Error('This session has no permission prompts.')) : this.#answerStructured(session, id, answer, from, () => guard.check());
        return tracker === undefined ? Promise.reject(new Error('This session has no permission prompts.')) : this.#answerTerminal(tracker, session, id, answer, from, () => guard.check());
      },
    };
  }
  /**
   * Gives a terminal launch's request the operator's answer by keys (design §6.2): the tracker claims it and names the steps, written one at a
   * time with the holder's revision-checked write, each while `check` holds and the screen still shows the dialog; the words go on one line,
   * since Enter would confirm the field. Throws when the keys did not all take.
   */
  async #answerTerminal(tracker: TerminalPermissions, session: Session, id: string, answer: PermissionAnswer, from: string, check: () => string | null): Promise<void> {
    const read = this.#answerRead(session);
    // The words are checked as typed, then their tabs and line breaks become spaces.
    const refused = answer.reason === undefined ? null : reasonRefusal(answer.reason);

    if (refused !== null) throw new Error(refused);
    const words = answer.reason?.replace(/ *[\r\n\t]+ */g, ' ').trim();
    const claimed = await tracker.answer(session, id, { decision: answer.decision, ...(words === undefined || words === '' ? {} : { reason: words }) }, from, read);
    let outcome: StagedOutcome = 'partial';

    try {
      outcome = await writeSteps((screen) => screen.promptId === claimed.promptId, claimed.steps, {
        read: () => tracker.screen(read),
        write: (data, rev) => this.deps.input.write(session.id, data, rev),
        check,
        now: this.deps.now,
        sleep: (ms) => this.#sleep(ms),
      });
    } finally {
      // Every claim reports one outcome, a failed screen read too; unknown counts as partial.
      claimed.wrote(outcome);
    }

    if (outcome !== 'confirmed') {
      this.deps.log(`session ${session.id}: the page's answer to permission request ${id} stopped ${outcome === 'none' ? 'before its first key' : 'partway'}`);
      throw new Error(outcome === 'none' ? 'The terminal shows something else now. Answer there, or try again here.' : "Volant Code's answer stopped partway; finish it in the Console.");
    }
  }
  /** Permission prompts, questions and start prompts read from the session's screen. */
  readonly prompts: TerminalPrompts = {
    read: async (session) => {
      // A structured leg has no screen; its requests are cards.
      if (isStructured(session)) return null;
      const snapshot = await this.deps.screen(session.id, 0).catch(() => null);

      if (snapshot === null) return null;
      const rows = await screenRows(snapshot);

      return { prompt: readPrompt(rows), rows, rev: snapshot.rev, keyAt: snapshot.keyAt };
    },
    keys: promptInput,
    same: samePrompt,
    // A permission dialog of a launch with a permission log is answered through its card.
    isPermission: (session, prompt) => {
      const dialog = readDialog(prompt.lines);
      // A menu whose first option is a Yes may be a permission dialog with its header cut off.
      const clipped = dialog === null && /^Yes\b/.test(prompt.options[0]?.label ?? '');

      // ExitPlanMode keeps its question handling, so its prompt keys still answer it.
      if ((dialog === null && !clipped) || dialog?.tool === 'ExitPlanMode') return false;

      try {
        return this.deps.terminalPermissions?.view(session) != null;
      } catch {
        // A log that cannot be read may track it: the card decides, never a key from an old page.
        return true;
      }
    },
  };
  cannotSend(session: Session): string | null { return isStructured(session) ? null : this.deps.input.cannotType(); }
  close(): void {
    this.#closed = true;
    for (const id of [...this.#readers.keys()]) this.#drop(id);
    for (const commands of this.#commands.values()) commands.close();
    for (const context of this.#contexts.values()) context.close();
    this.#commands.clear(); this.#contexts.clear();
  }
  context(session: Session): ContextView | null {
    if (!this.supports(session) || session.nativeSessionId === null) {
      this.#contexts.get(session.id)?.close();
      this.#contexts.delete(session.id);
      return null;
    }

    let context = this.#contexts.get(session.id);

    if (context === undefined) {
      context = new TranscriptContext();
      this.#contexts.set(session.id, context);
    }

    return context.read(this.#transcript(session));
  }
  /** The context meter's details: the latest request's tokens from the end of the session's transcript. */
  details(session: Session): ContextDetails {
    return { harness: 'claude', parts: transcriptDetails(this.#transcript(session)).parts };
  }
  async poll(sessions: Session[]): Promise<void> {
    const live = sessions.filter(session => this.supports(session) && session.nativeSessionId !== null && session.state !== 'starting');
    await eachAtMost(live, POLL_READS, (session) => this.#read(session));
    for (const [id, reader] of [...this.#readers]) {
      if (live.some(s => s.id === id)) continue;
      const ended = this.deps.store.sessions.session(id);
      if (ended !== null) await this.#readAll(reader, ended);
      if (this.#closed || this.#readers.get(id) !== reader) continue;
      reader.conversation.end(); this.#drop(id);
    }
    for (const [id, input] of this.#inputs) if (!this.#readers.has(id) && input.pending === 0) this.#inputs.delete(id);
  }
  /** Reads an ended session's transcript, a bounded batch at once; what is left the next poll reads before it ends the conversation. */
  readEnded(session: Session): void {
    if (session.state !== 'ended' || this.#readers.has(session.id)) return;
    const reader = this.#reader(session);
    if (this.#readBatch(reader, session)) return;
    reader.conversation.end(); this.#drop(session.id);
  }
  /** Reads a bounded batch of the transcript of a live session at once, as a poll would, without its screen; `pending` says whether more is left. */
  readNow(session: Session): void {
    if (this.supports(session) && session.nativeSessionId !== null && session.state !== 'starting' && session.state !== 'ended') this.#readBatch(this.#reader(session), session);
  }
  /**
   * Whether the transcript is not yet read up to the end of the session's current turn, so its last reply may not be stored yet: the transcript's
   * tail shows a turn still running, or lines are left after one bounded batch, as a turn end's own read takes.
   */
  pending(session: Session): boolean {
    if (!this.supports(session) || session.nativeSessionId === null || session.state === 'starting' || session.state === 'ended') return false;
    const reader = this.#reader(session);
    const file = this.#follow(reader, session);
    if (file === null) return false;
    // A first read starts near the end, so a long transcript is not read whole at a turn end; a replaced file starts there again.
    const turn: { cursor: TranscriptCursor; inTurn: boolean } = (reader.turn ??= { cursor: file.cursor({ tail: TURN_TAIL_BYTES }, (lines, restarted) => {
      if (restarted) turn.inTurn = false;
      for (const line of lines) {
        const entry = line.json;
        if (entry === null || entry['isSidechain'] === true) continue;
        // Claude Code writes stop_hook_summary after a turn's last reply when a Stop hook ran, and turn_duration after it for most turns.
        // An interruption ends the turn too, with neither (M198).
        if ((entry['type'] === 'system' && (entry['subtype'] === 'stop_hook_summary' || entry['subtype'] === 'turn_duration')) || isInterruption(entry)) turn.inTurn = false;
        else if (entry['type'] === 'assistant' || (entry['type'] === 'user' && entry['isMeta'] !== true)) turn.inTurn = true;
      }
    }), inTurn: false });
    reader.more = this.#readBatch(reader, session);
    return turn.inTurn || reader.more;
  }
  /**
   * Reads the transcript until it is read up to the end of the current turn, so the turn end's read sees its last reply: lines already written
   * are read in batches that let other work run, and for lines not written yet it waits, giving up after about 2 s.
   */
  async catchUp(session: Session): Promise<void> {
    for (let tries = 0; tries < TURN_END_TRIES; ) {
      const now = this.deps.store.sessions.session(session.id);
      if (this.#closed || now === null || !this.pending(now)) return;
      const reader = this.#readers.get(now.id)!;
      // Lines already written are read at once; a read that made no progress, as when it failed, waits as Claude Code's lines do.
      if (reader.more === true && (await this.#readAll(reader, now))) continue;
      await this.#sleep(TURN_END_POLL_MS);
      tries++;
    }
  }
  send(session: Session, message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void {
    if (this.deps.structured !== undefined && isStructured(session)) {
      void this.deps.structured.input.send(session, message, text, done, guard);
      return;
    }
    const { steps, ...rest } = guard;
    // Only the terminal escapes a dictated message's words; the structured leg above sends them as written.
    void this.#input(session).send(message.origin === 'voice' ? terminalText(message) : text, done, { ...rest, id: message.id, ...(steps === undefined ? {} : { steps: (typed: InputSteps) => steps({ text: (now) => stepsText(typed, now), sent: (now) => sentLine(typed, now) }) }) });
  }
  resolve(message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: ResolveGuard): void {
    const session = this.deps.store.sessions.session(message.sessionId);
    if (session !== null && this.deps.structured !== undefined && isStructured(session) && message.launch === session.launchId) { this.deps.structured.input.resolve(message, done); return; }
    if (session === null || message.pastedAt === null || message.launch == null) { done({delivery:'not-sent',error:message.pastedAt === null ? RESTARTED_UNTYPED : RESTARTED}); return; }
    void this.#input(session).resolve(text, message.pastedAt, done, RESTARTED, guard);
  }
  async commands(session: Session): Promise<SlashCommand[]> {
    if (this.deps.structured !== undefined && isStructured(session)) {
      return structuredCommands(this.deps.structured.sessions.live(session.id)?.reader.init ?? null, await this.#transcriptCommands(session));
    }

    return this.#transcriptCommands(session);
  }
  #transcriptCommands(session: Session): Promise<SlashCommand[]> {
    let commands = this.#commands.get(session.id);
    if (commands === undefined) { commands = new SessionCommands(); this.#commands.set(session.id, commands); }
    return commands.list(this.#transcript(session));
  }
  #reader(session: Session): Reader {
    let reader = this.#readers.get(session.id);

    if (reader === undefined) {
      reader = {
        conversation: new SessionConversation(session.id, session.workItemId, {
          store: this.deps.store.conversations,
          sessionLog: this.deps.sessionLog(session),
          now: this.deps.now,
          newId: this.deps.newId,
          onChange: (change) => this.changed(session.id, change),
          delivery: (messageIds, evidence) => this.deps.delivery(session.id, messageIds, evidence),
          log: this.deps.log,
          launch: () => this.deps.store.sessions.session(session.id)?.launchId ?? null,
        }),
        workItemId: session.workItemId,
        lastBusy: 0,
        rev: null,
        nativeSessionId: null,
        file: null,
      };
      this.#readers.set(session.id, reader);
    }

    return reader;
  }

  /** The transcript file of the session's current Claude session ID; null while it has none. */
  #transcript(session: Pick<Session, 'cwd' | 'nativeSessionId'> | null): TranscriptFile | null {
    return session?.nativeSessionId == null ? null : this.deps.transcripts.file(session.cwd, session.nativeSessionId);
  }

  /**
   * The transcript file of the session's current Claude session ID, which the conversation follows, and Claude Code's titles are read from for a
   * work item whose source takes them. A new Claude session ID starts the titles and the turn again.
   */
  #follow(reader: Reader, session: Session): TranscriptFile | null {
    if (reader.nativeSessionId !== session.nativeSessionId) {
      reader.conversation.close();
      reader.title?.cursor.close();
      reader.turn?.cursor.close();
      delete reader.title;
      delete reader.turn;
      reader.nativeSessionId = session.nativeSessionId;
      reader.file = null;
    }

    reader.file ??= this.#transcript(session);

    const file = reader.file;

    if (file === null) {
      return null;
    }

    reader.conversation.follow(file);

    if (reader.title === undefined && this.#titled(session) !== null) {
      const title: TitleRead = { cursor: file.cursor({ at: 0 }, (lines) => this.#titleLines(title, session, lines)), manual: null, last: null };

      reader.title = title;
    }

    return file;
  }

  /** The session's work item and ticket when Claude Code's titles name its work item, never a child session's, else null. */
  #titled(session: Session): { item: WorkItem; ticket: Ticket } | null {
    if (this.deps.harnessTitle === undefined || session.kind === 'child') return null;
    const item = this.deps.store.work.workItem(session.workItemId);
    const ticket = item === null ? null : this.deps.store.work.ticket(item.ticketId);
    return item === null || ticket === null || !isSession(item, ticket) ? null : { item, ticket };
  }

  /** Keeps the latest name given in Claude Code among the lines, other than the session's own name; its automatic titles are not read. */
  #titleLines(title: TitleRead, session: Session, lines: readonly TranscriptLine[]): void {
    for (const line of lines) {
      if (!line.text.includes('"custom-title"')) continue;
      const entry = line.json;
      const text = entry?.['customTitle'];
      if (entry?.['type'] !== 'custom-title' || typeof text !== 'string' || text.trim() === '' || this.#titled(session) === null || isSessionName(text.trim())) continue;
      title.manual = text.trim();
    }
  }

  /** Hears the latest name given in Claude Code that the lines read since the last read ended give. */
  #heardTitle(reader: Reader, session: Session): void {
    const title = reader.title;
    if (title === undefined || this.deps.harnessTitle === undefined) return;
    const latest = title.manual;
    title.manual = null;
    if (latest !== null && latest !== title.last) {
      title.last = latest;
      this.deps.harnessTitle(session.workItemId, latest, session.id);
    }
  }

  /**
   * Reads one bounded batch of the transcript for the conversation, the titles and the turn; returns whether more may be left, as it may after a
   * failed read. A failed read stops no other session's read.
   */
  #readBatch(reader: Reader, session: Session): boolean {
    if (session.nativeSessionId === null) return false;
    let more = true;
    try {
      const file = this.#follow(reader, session);
      more = reader.conversation.readTranscript(file, [reader.title?.cursor, reader.turn?.cursor].filter((cursor) => cursor !== undefined));
      delete reader.readError;
    } catch (error) {
      this.#readFailed(reader, session, error);
    }
    this.#heardTitle(reader, session);
    return more;
  }

  /**
   * Reads the session's transcript to its end for every part that reads it, in batches that let other work run; returns whether the session's
   * reads moved on.
   */
  async #readAll(reader: Reader, session: Session): Promise<boolean> {
    const file = session.nativeSessionId === null ? null : this.#follow(reader, session);
    if (file === null) return false;
    const cursors = [reader.conversation.follow(file), reader.title?.cursor, reader.turn?.cursor];
    const offsets = (): string => cursors.map((cursor) => cursor?.offset).join();
    const from = offsets();
    try {
      await file.read();
      delete reader.readError;
    } catch (error) {
      this.#readFailed(reader, session, error);
    }
    // A session that moved to another transcript, or reads that stopped, while this read ran.
    if (this.#closed || this.#readers.get(session.id) !== reader || reader.file !== file) return false;
    reader.more = false;
    this.#heardTitle(reader, session);
    return offsets() !== from;
  }

  /** Logs a failed read once until it reads again. */
  #readFailed(reader: Reader, session: Session, error: unknown): void {
    const message = String(error);
    if (reader.readError !== message) this.deps.log(`session ${session.id} conversation read failed: ${message}`);
    reader.readError = message;
  }

  /** Stops the session's reads and forgets them. */
  #drop(id: string): void {
    const reader = this.#readers.get(id);
    reader?.conversation.close();
    reader?.title?.cursor.close();
    reader?.turn?.cursor.close();
    this.#readers.delete(id);
    this.#commands.get(id)?.close();
    this.#commands.delete(id);
    this.#contexts.get(id)?.close();
    this.#contexts.delete(id);
    this.deps.terminalTools?.forget(id);
  }

  async #read(session: Session): Promise<void> {
    if (this.#closed) return;
    const reader = this.#reader(session);
    const busy = session.state === 'running';
    const now = this.deps.now();

    if (busy) {
      reader.lastBusy = now;
    }

    // The screen first, so a reply drawn just before its transcript line was written is held for it, not published from the screen after it.
    // A structured leg has no screen.
    if (now - reader.lastBusy < SCREEN_AFTER_MS && !isStructured(session)) {
      const screen = await this.deps.screen(session.id, SNAPSHOT_SCROLLBACK).catch(() => null);

      if (screen !== null && screen.rev !== reader.rev) {
        const read = await readSnapshot(screen, this.#ansiTheme);

        if (this.#closed || this.#readers.get(session.id) !== reader) return;
        reader.rev = screen.rev;
        reader.conversation.readScreen(read);
      }

      if (this.#closed || this.#readers.get(session.id) !== reader) return;
    }

    await this.#readAll(reader, session);
    if (this.#closed || this.#readers.get(session.id) !== reader) return;
    reader.conversation.tick(busy);
    if (!isStructured(session) && session.launchId != null && this.deps.terminalTools?.read(session.id, session.launchId) === true) this.deps.viewChanged?.(session.id);
  }

  #input(session: Session): SessionInput {
    let input = this.#inputs.get(session.id);

    if (input === undefined) {
      const id = session.id;

      input = new SessionInput(id, {
        snapshot: async () => {
          // The holder client's request deadline bounds the read and the write, so a typed message never waits on the holder for ever.
          const screen = await this.deps.screen(id, 0);

          if (screen === null) {
            throw new Error('The terminal host is not connected.');
          }

          return screen;
        },
        write: (data) => this.deps.input.write(id, data),
        transcript: () => this.#transcript(this.deps.store.sessions.session(id)),
        check: () => this.#check(id, this.deps.store.sessions.session(id)?.launchId ?? null),
        reserve: () => this.deps.input.reserve(id, this.deps.store.sessions.session(id)?.launchId ?? null, 'send'),
        launch: () => this.deps.store.sessions.session(id)?.launchId ?? null,
        now: this.deps.now,
        sleep: (ms) => this.#sleep(ms),
        log: this.deps.log,
      });
      this.#inputs.set(id, input);
    }

    return input;
  }


  #sleep(ms: number): Promise<void> {
    return this.deps.sleep?.(ms) ?? new Promise((resolve) => setTimeout(resolve, ms));
  }

  #check(id: string, launch: string | null): string | null {
    const session = this.deps.store.sessions.session(id);
    return session === null || session.state === 'ended' ? 'The session ended.' : (session.launchId ?? null) !== launch ? 'The session was relaunched.' : null;
  }
}
/** Runs `run` for each item, at most `limit` at once and each item once; once all have settled, throws the first failure. */
async function eachAtMost<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const failures: unknown[] = [];

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      try { await run(items[next++]!); } catch (error) { failures.push(error); }
    }
  }));

  if (failures.length > 0) throw failures[0];
}

/** Built-in commands that only Claude Code's terminal app runs, which a structured leg does not offer (§6); `/compact` runs in both. */
const TERMINAL_ONLY = new Set(['clear', 'model', 'config', 'resume', 'login', 'logout', 'theme', 'vim', 'exit', 'quit', 'help', 'status', 'doctor', 'ide', 'terminal-setup', 'permissions', 'agents', 'mcp', 'memory', 'hooks', 'bashes', 'add-dir', 'export', 'rewind', 'statusline', 'output-style', 'privacy-settings', 'upgrade', 'release-notes', 'tasks', 'plugin']);

/**
 * A structured leg's slash commands: those its `system/init` names, its skills included, else the transcript's while no turn has run, less the
 * terminal-only built-ins; descriptions come from the transcript's list where it has one.
 */
export function structuredCommands(init: { commands: string[]; skills: string[] } | null, known: readonly SlashCommand[]): SlashCommand[] {
  const described = new Map(known.map((command) => [command.name, command.description]));
  const names = init === null ? known.map((command) => command.name) : [...new Set([...init.commands, ...init.skills])];

  return names.map((name) => name.replace(/^\//, '')).filter((name) => !TERMINAL_ONLY.has(name)).map((name) => ({ name, description: described.get(name) ?? '' }));
}

/** Whether Claude Code draws in one of its ANSI themes, from the global config the session reads. */
export function ansiTheme(claudeConfig: string): boolean {
  try {
    return /ansi/i.test(String((JSON.parse(readFileSync(claudeConfig, 'utf8')) as { theme?: unknown }).theme ?? ''));
  } catch {
    return false;
  }
}

/** Claude's projects folder and global config for a settings path under `CLAUDE_CONFIG_DIR` or `~/.claude`. */
export function claudePaths(claudeRoot: string, home: string, configDirSet: boolean): { projectsDir: string; claudeConfig: string } {
  return { projectsDir: join(claudeRoot, 'projects'), claudeConfig: configDirSet ? join(claudeRoot, '.claude.json') : join(home, '.claude.json') };
}
