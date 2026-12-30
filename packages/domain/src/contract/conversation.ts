import type { ConversationMessage, ConversationReply, ConversationState, TranscriptCheckpoint } from '../conversation/conversation.js';
import type { DeliveryEvidence } from '../conversation/delivery.js';
import type { ArtifactTag } from '@volant/shared/conversation/replyTags';
import type { Session, Ticket, WorkItem } from '../model.js';
import type { NativeRequest, ScreenPrompt, SlashCommand } from '@volant/shared/routes/sessionRoutes';
import type { ModelRef, RunningModel, SwitchFields } from '@volant/shared/models';
import type { LogLevel } from './log.js';
import type { MessageHold, PermissionAnswer, PermissionEnd, PermissionRequest } from './permission.js';

/** The lines of a reply read from one API message, which Claude Code writes one per content block. */
export type ReplyBlock = { uuid: string | null; text: string };

/** The conversation records a harness's adapter reads and writes for a session whose transcript it reads; the server passes the store's. */
export interface ConversationStore {
  /** Adds a message to a session's conversation; false, storing nothing, for a session no longer stored. */
  addMessage(message: Omit<ConversationMessage, 'ord'>): boolean;
  /** Changes a message's other fields; its delivery only the server settles, from what the harness reports (`ConversationPorts.delivery`). */
  updateMessage(id: string, patch: Partial<Pick<ConversationMessage, 'at' | 'transcriptUuid' | 'provisional' | 'withdrawn' | 'pastedAt'>>): void;
  message(id: string): ConversationMessage | null;
  /** The message a transcript line added; of messages typed as one, which share the line, the last. */
  messageByTranscriptUuid(sessionId: string, uuid: string): ConversationMessage | null;
  /** A session's sent messages not yet received, oldest first. */
  provisionalMessages(sessionId: string): ConversationMessage[];
  /** A session's typed messages that may still reach its transcript, oldest first: pasted, not `not-sent`, and not yet matched to an entry. */
  typedAwaitingTranscript(sessionId: string): ConversationMessage[];
  /** Moves a message or reply after every item before it, because its transcript line was just read. */
  placeLast(id: string): void;
  /** The newest message of a session that its harness received, which a reply read after a restart answers. */
  latestMessageId(sessionId: string): string | null;
  /** Whether a transcript entry is already in the session's conversation. */
  hasTranscriptEntry(sessionId: string, uuid: string): boolean;
  /**
   * How many of the first entries of `ids`, the session's whole record in order, retention already deleted from its conversation. A harness that
   * reads its whole record again passes over them, since they would come back as new.
   */
  prunedEntries(sessionId: string, ids: readonly string[]): number;
  reply(id: string): ConversationReply | null;
  /**
   * Sets the transcript line a reply belongs to; on a note, the line it waits to follow (`SessionConversation.note`), and its `source` once it
   * follows it.
   */
  updateReply(id: string, patch: Partial<Pick<ConversationReply, 'transcriptUuid' | 'source'>>): void;
  /** A session's newest replies, newest first. */
  latestReplies(sessionId: string, limit: number): ConversationReply[];
  /** The reply read from an API message, with the UUIDs and texts of its lines, in order. */
  replyOfApiMessage(sessionId: string, apiMessageId: string): { replyId: string; blocks: ReplyBlock[] } | null;
  /** The line texts of a session's newest `limit` replies joined from API messages, newest first. */
  replyBlocks(sessionId: string, limit: number): string[];
  setApiMessage(replyId: string, apiMessageId: string, blocks: ReplyBlock[]): void;
  checkpoint(sessionId: string): TranscriptCheckpoint | null;
  /** Keeps a session's transcript checkpoint; none for a session no longer stored. */
  setCheckpoint(checkpoint: TranscriptCheckpoint): void;
}

/** What changed in a session's conversation, for the windows that show it. */
export type ConversationChange =
  | { type: 'message'; message: ConversationMessage }
  | { type: 'reply'; reply: ConversationReply }
  | { type: 'state'; state: ConversationState }
  /** A reply's transcript copy names files outside the artifact folder as artifacts; each tag sent once per reply. */
  | { type: 'artifacts'; replyId: string; artifacts: ArtifactTag[] };

/**
 * A tool call a harness read from its record, in source order: the native ID of the message or reply before it (`after`), when it ran and its
 * label; `stage` for a `stage` report, which heads the turn's next chapter and is not counted; a
 * command that also does something else is a call of its own before it.
 */
export interface RecordCall {
  after: string;
  at: number;
  label: string;
  stage?: true;
}

/** A message or reply as a harness's record holds it, with the native ID its stored copy would have. */
export interface RecordItem {
  type: 'message' | 'reply';
  nativeId: string;
  text: string;
  at: number;
  /** The reply is progress by its place in the record, which the view dims. */
  aside?: boolean;
}

/** Where a published copy came from: a terminal's screen, a structured leg's stream, or the transcript, which replaces either in place. */
export type Via = ConversationReply['source'];

/**
 * The server's hold on a session's input: its place in the session's lane, after the operations admitted before it, such as an end or a
 * resume. `current()` turns false once a Stop took the lane from it or a later operation started past its deadline, so each write checks it.
 */
export type Reservation = { current(): boolean; release(): void } | { refused: string };

/**
 * What became of a message the server handed a harness. `held`: the harness wrote nothing, because what it checked under its reservation holds
 * the message back, and hands it back to the server's queue (design §7).
 */
export type DeliveryOutcome = { delivery: 'sent' } | { delivery: 'not-sent'; error: string } | { delivery: 'uncertain'; error: string } | { delivery: 'held'; hold: MessageHold };

/** A typed message's steps, as its harness describes them for the server log once its outcome is known. */
export interface DeliverySteps {
  /** Each step's duration up to `now`, such as "queue 0 ms, guards 48 ms, …". */
  text(now: number): string;
  /** The line for a sent message: a warning when it was slow or its text was not seen. */
  sent(now: number): { line: string; level: LogLevel };
}

/** The server's checks around a message it sends to a session. */
export interface SendGuard {
  /** Why the message can no longer go to the session, such as that it ended; null while it can. */
  check(): string | null;
  reserve(): Promise<Reservation>;
  /** Hears when the harness starts writing the message into the session. */
  pasting?(at: number): void;
  /** The message is a slash command. */
  command?: boolean;
  /** Messages with the same value may be delivered as one. */
  combine?: string;
  steps?(steps: DeliverySteps): void;
  /**
   * What holds the message back now, such as an open permission request, which the harness checks under its reservation immediately before
   * writing; with one, it writes nothing and settles the message `held`.
   */
  blocked?(): MessageHold | null;
  /**
   * The message is another session's, not the operator's: a harness that would queue it behind a running turn, where it would hold the operator's
   * Stop and every later message, holds it instead until the turn ends.
   */
  fromSession?: true;
  /**
   * The operator's change of the model, effort or speed this message's turn carries, for a harness whose `ModelSwitching` has no `switch`: it goes
   * with the turn's start, and each change taken goes to `ConversationPorts.modelSwitched` once the turn is sent.
   */
  switch?: ModelSwitch;
}

/** The server's checks around a message a stopped server left open, which the harness settles without sending it again. */
export interface ResolveGuard {
  check(): string | null;
  reserve(): Promise<Reservation>;
}

/** An interrupt's guard, with whether a message its harness queued goes back to the operator's composer. */
export interface InterruptGuard extends ResolveGuard {
  returns?(messageId: string): boolean;
}

/** The server's check before each write of a permission answer; the server holds the answer lane, which the harness neither takes nor releases. */
export type AnswerGuard = Pick<ResolveGuard, 'check'>;

export type ConversationChanged = (sessionId: string, change: ConversationChange) => void;

/** Where a harness writes the items it read of one session's conversation; the server stores them and tells the windows. */
export interface ConversationSink {
  /** A message in the session, matched by `nativeId`, and to a message the server sent by `clientId`. */
  message(nativeId: string, text: string, at: number, clientId: string | null): void;
  /**
   * A reply; `aside` when the harness wrote it as progress, such as Codex's commentary, which the view dims. `partial`: its text so far, while
   * the harness writes it, which the whole reply replaces in place.
   */
  reply(nativeId: string, text: string, at: number, aside?: boolean, partial?: boolean): void;
  /** The partial reply will not be finished, as after an interrupt: its text stays as an aside, never an answer, unless the whole reply still comes. */
  settle(nativeId: string): void;
  /** A note of Volant Code's own, such as a change it found in the session's settings; with `key`, one already written under it is not written again. */
  note(text: string, transcriptUuid?: null, key?: string): void;
}

/** A copy of a reply a harness read, for the server's log to publish. */
export interface ReplyCopy {
  text: string;
  /** When it was written, epoch milliseconds. */
  at: number;
  via: Via;
  /** The reply this later copy of it updates in place. */
  replaces?: string | undefined;
  /** The message the reply answers; a later screen copy keeps the answer of the reply it updates. */
  answers: string | null;
  /** The reply's transcript line; null when it has none, and then a later copy keeps the line of the reply it updates. */
  transcriptUuid: string | null;
  /** Whether a transcript copy that updates a reply moves it to the end; true when left out. */
  move?: boolean;
  /**
   * The reply is progress by its place, such as text in a message that goes on to a tool call, which the view dims whatever its tags; a later
   * copy that is not from the transcript keeps a reply an aside.
   */
  aside?: true;
  /**
   * The API message the reply is read from, with its lines read so far: stored with a new reply in one write, and before a later copy's line,
   * so `replyOfApiMessage` finds every reply a stop left.
   */
  apiMessage?: { id: string; blocks: ReplyBlock[] };
  /**
   * Text a structured stream shows after this copy's text, which the transcript has and Claude is still writing: the reply shows it, but no
   * question, state or artifact is read from it.
   */
  live?: string;
}

/**
 * The server's log of one session's conversation, for a harness that reads a reply from more than one copy, such as Claude's screen and
 * transcript: it publishes and withdraws replies.
 */
export interface SessionLog {
  /** Publishes a copy: a new reply, or a later copy of one in place. Returns the reply's ID. */
  publish(copy: ReplyCopy): string;
  /** A screen copy that was never a reply. */
  withdraw(id: string): void;
  /**
   * A note of Volant Code's own, such as a change it found in the session's settings. With `transcriptUuid`, the line it waits to follow, it is
   * placed with the items not in the transcript yet until that line is read. With `key`, one already written under it is not written again. Returns its ID.
   */
  note(text: string, transcriptUuid?: string | null, key?: string): string;
}

/** A screen read of a held session from the holder; null when the holder is not connected or does not serve snapshots. */
export type ReadHeldScreen = (session: string, scrollback: number) => Promise<{ data: string; cols: number; rows: number; rev: number; keyAt: number | null } | null>;

/** Typing into held sessions: the server's input reservation and the holder's `write`. */
export interface HeldInput {
  /** Reserves the session's input for a message (`send`) or an answer to what it waits on (`answer`). */
  reserve(sessionId: string, launch: string | null, kind: 'send' | 'answer'): Promise<Reservation>;
  /** With `ifRev`, a snapshot's revision, the holder types only while the screen is still the one read. Rejects with `NotWritten` when nothing was written. */
  write(session: string, data: string, ifRev?: number): Promise<{ rev: number }>;
  /** Why the holder cannot take `write`, as one from an older build cannot; null when it can. */
  cannotType(): string | null;
}

/** A key the page may send to a prompt: an option's digit, Escape, or → on a question form. */
export type PromptKey = `${number}` | 'escape' | 'next';

/** A session's screen read as a prompt: the prompt it shows, or null when it shows none, with the rows it was read from. */
export interface PromptScreen {
  prompt: ScreenPrompt | null;
  rows: string[];
  rev: number;
  /** When a terminal last typed into the session, from the holder; null when none has. */
  keyAt: number | null;
}

/** The harness interprets its screen and maps prompt choices to terminal keys. The server checks the page, holds the input and writes the keys. */
export interface TerminalPrompts {
  /** The session's screen as a prompt; null when the holder did not show it. */
  read(session: Session): Promise<PromptScreen | null>;
  /** The keys that press `key` on the prompt `rows` show, and whether Enter confirms it once the cursor is on that option. */
  keys(rows: readonly string[], key: PromptKey): { keys: string[]; confirm: boolean };
  /** Whether two reads show the same prompt, wherever its cursor is. */
  same(one: ScreenPrompt, other: ScreenPrompt): boolean;
  /** Whether the prompt is a permission dialog the session's permission cards answer, which the prompt keys must not; absent where none is. */
  isPermission?(session: Session, prompt: ScreenPrompt): boolean;
}

/** Harness mechanics only. The service owns scope checks, storage delivery, streams, unread and artifacts. */
export interface ConversationAdapter {
  /** Reads the conversations of the given active sessions, which are all of its harness's. */
  poll(sessions: Session[]): Promise<void>;
  readEnded(session: Session): void;
  /** Reads what the session has written so far at once, between polls, where the harness can read it synchronously. */
  readNow?(session: Session): void;
  /** Whether a reply of the session may not be stored yet and can only be read asynchronously. */
  pending?(session: Session): boolean;
  /** Reads what `pending` says may be held back. */
  catchUp?(session: Session): Promise<void>;
  /**
   * Sends `text`, the message's words with Volant Code's tags before them (`messageTags`), as written: a harness that types into a terminal
   * escapes it there, from `message`'s origin and `guard.command`.
   */
  send(session: Session, message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void;
  resolve(message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: ResolveGuard): void;
  commands(session: Session): SlashCommand[] | Promise<SlashCommand[]>;
  cannotSend(session: Session): string | null;
  /** Why no session of the harness takes a message or resumes until its program, which shuts down, is replaced; null while they do. */
  restarting?(): string | null;
  close(): void;
  requests?(session: Session): NativeRequest[];
  /** What the session's running turn does now, such as the tool it runs, for a harness that reads it live; null when not known. Not stored. */
  activity?(session: Session): string | null;
  /** A problem the harness reported that its running turn may still recover from; null for none. Not stored. */
  turnWarning?(session: Session): string | null;
  /**
   * Reads the session's tool calls from its record, oldest first, for a harness that counts them: once when a turn ends, and when the page opens
   * a chapter's calls. Null once the record is gone; throws when it cannot be read now, as when another process holds it.
   */
  toolCalls?(session: Session): Promise<RecordCall[] | null>;
  /**
   * Reads the session's messages and replies from its whole record, oldest first, when the page asks for items older than the stored ones. Null
   * once the record is gone; throws when it cannot be read now.
   */
  record(session: Session): Promise<RecordItem[] | null>;
  /**
   * Whether the harness no longer has an ended session's record, as known now; false while it cannot tell. A harness that asks its program checks
   * again on each `readEnded` and calls `viewChanged` when the answer changes.
   */
  gone(session: Session): boolean;
  answer?(session: Session, id: string, answer: unknown): Promise<void>;
  /**
   * Ends the running turn and keeps the session, holding its input like an answer (`guard.reserve`); a harness that can takes the messages
   * `guard.returns` names out of its own queue and reports each `undelivered`, so none starts a turn. Resolves once the interrupt is settled,
   * with why not, or null. Required of every harness that runs structured sessions (`checkModes`).
   */
  interrupt?(session: Session, guard: InterruptGuard): Promise<string | null>;
  /**
   * The text a message, or messages pasted together into one launch, were typed as, each with its tags (`messageTags`) and in its terminal's
   * escaping, which the server's recovery of messages a stopped server left open compares; without it each message is typed alone.
   */
  joinMessages?(messages: readonly ConversationMessage[]): string;
  /** The prompts its sessions show in their terminal, for a harness whose sessions ask there. */
  prompts?: TerminalPrompts;
  /** The tool calls its sessions' agents wait on the operator to allow, for a harness whose sessions ask for permission. */
  permissions?: PermissionRequests;
  /** Permission choices and the harness's confirmed mode for this launch. */
  permissionsConfig?: {
    /** Modes advertised by this launch, when available. */
    modes?(session: Session): readonly string[] | null;
    current?(session: Session): string | null;
    /** Whether the session takes `mode` only by restarting, for a session that switches its other modes in place. */
    restarts?(session: Session, mode: string): boolean;
    switch(session: Session, mode: string, check: () => string | null): Promise<void>;
  };
  /** Switches a running session's model, effort or speed, for a harness whose sessions switch in some mode. */
  models?: ModelSwitching;
}

/** A switch a harness is sent for a running session: each absent field unchanged, a null effort or speed none, for a model that takes none. */
export interface ModelSwitch {
  /** What the operator chose, and the ID it launches. */
  model?: { requested: ModelRef; id: string };
  effort?: string | null;
  speed?: string | null;
}

/**
 * A harness's switch of a session's model, effort and speed within the session, which the operator's Send applies before its message
 * (operator decision 2026-12-18).
 */
export interface ModelSwitching {
  /** The fields the session can switch now, or why it can switch none. */
  switches(session: Session): SwitchFields | { readOnly: string };
  /**
   * What the harness last reported the session runs with, where that report is authoritative; null fields where it says nothing, for the server
   * to take from the session's record.
   */
  running(session: Session): RunningModel | null;
  /**
   * Switches the session in place, holding its input like an answer (`guard.reserve`) and checking `guard.check` before it writes; throws why not.
   * Each switch taken goes to `ConversationPorts.modelSwitched`. A harness without it takes the switch with the message's turn (`SendGuard.switch`).
   */
  switch?(session: Session, to: ModelSwitch, guard: ResolveGuard): Promise<void>;
}

/** A harness's permission requests and answers (design §4.2), for a harness whose sessions ask the operator to allow tool calls. */
export interface PermissionRequests {
  /** The session's open requests, oldest first. */
  open(session: Session): PermissionRequest[];
  /** What keeps the session's messages back now: the oldest open request, or one this server answered whose effect has not settled; null for none. */
  blocker(session: Session): { requestId: string } | null;
  /**
   * Whether the session's requests are known, as after a server restart once its harness's state is read again; true when left out. A message
   * a stopped server left waiting goes only once they are.
   */
  ready?(session: Session): boolean;
  /**
   * Answers one under the server's `answer` reservation, which `guard.check` says is still held before each write: checks it is still open,
   * answerable, not claimed by another answer, and the decision is offered; claims it, then gives the answer by the harness's own means, a
   * protocol reply or keys written to its terminal. A claimed request stays open, keeps its holds and refuses other answers; it becomes answered
   * once the answer is given, and returns to open when nothing was written. `from` names the device that answered, for the end's note; the
   * operator's words come as typed, which the harness fits to its own field. Resolves once given; throws with why not. Never called but for the
   * operator's answer.
   */
  answer(session: Session, id: string, answer: PermissionAnswer, from: string, guard: AnswerGuard): Promise<void>;
}

/** What the server gives a harness's conversation adapter: where it writes conversations, the terminal holder, and the server's clock, IDs and log. */
export interface ConversationPorts {
  /** The store reads and conversation writes the harnesses' adapters make. */
  store: {
    sessions: { session(id: string): Session | null };
    work: { workItem(id: number): WorkItem | null; ticket(id: number): Ticket | null };
    conversations: ConversationStore & {
      /** Typed messages a stopped server left `open`, which the harness settles. */
      openMessages(): ConversationMessage[];
    };
  };
  changed: ConversationChanged;
  /** Where the session's conversation items go; asked once per session. */
  sink(session: Session): ConversationSink;
  /** The session's conversation log, for a harness that publishes and withdraws replies itself; asked once per session it reads. */
  sessionLog(session: Session): SessionLog;
  screen: ReadHeldScreen;
  input: HeldInput;
  now(): number;
  newId(): string;
  /** Hears a name the operator gave session `sessionId` in its harness's CLI. */
  harnessTitle(workItemId: number, title: string, sessionId: string): void;
  /** What the page shows of a session from its adapter changed: its native requests or its activity. */
  viewChanged(calls?: string): void;
  /** A permission request of the session ended (design §3.3): the server releases the messages it held and notes the end in the conversation. */
  permissionEnded(sessionId: string, request: PermissionRequest, end: PermissionEnd): void;
  /**
   * What the harness saw of messages of the session the server sent, such as that its agent accepted one or the transcript line that confirms
   * messages typed as one: the server settles their delivery from it (`deliveryPatch`), stores every change, then tells the windows once each.
   */
  delivery(sessionId: string, messageIds: readonly string[], evidence: DeliveryEvidence): void;
  /**
   * A message the harness counted as sent was dropped before its agent took it, as a queued message canceled by a Stop: it leaves the
   * conversation, its answers reopen and its text goes back to the composers showing the session, as for a message not sent.
   */
  undelivered(messageId: string, error: string): void;
  /**
   * The harness took a switch of the session's model, effort or speed under `launchId`, from its next turn; `resolved` is the model ID it
   * answered, where it answers one. The server records it on the session.
   */
  modelSwitched(sessionId: string, launchId: string | null, to: ModelSwitch, resolved: string | null): void;
  log(line: string, level?: LogLevel): void;
}

/** A harness's conversation part: the adapter the conversation service asks for its sessions. */
export interface ConversationHarness {
  conversation(ports: ConversationPorts): ConversationAdapter;
}
