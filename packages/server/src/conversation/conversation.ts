import { t } from '@volant/shared/language/serverTexts';
import { shownTitle } from '@volant/domain/model';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ConversationMessage, ConversationReply, ConversationState, MessageAnswer, MessageQueued, MessageSender } from '@volant/domain/conversation/conversation';
import type { Harness, Session, WorkItem } from '@volant/domain/model';
import { isSession } from '@volant/domain/sources/builtInSources';
import type { HarnessSessionView, TerminalPrompt, TitleReader } from '@volant/domain/contract/harness';
import type { Store } from '../db/store.js';
import type { ConversationAdapter, ConversationChange, ConversationChanged, ConversationPorts, ConversationSink, DeliveryOutcome, DeliverySteps, HeldInput, ModelSwitch, ModelSwitching, RecordCall, RecordItem, SessionLog, TerminalPrompts, ConversationStore } from '@volant/domain/contract/conversation';
import type { ArtifactTag } from '@volant/shared/conversation/replyTags';
import { plainError, RepeatedLog } from '@volant/core/log';
import { activeModes, runsIn } from '@volant/domain/harnesses/harness';
import { CONVERSATION_RETENTION, countsUnread, fromAnotherSession, inTranscript, stateStale } from '@volant/domain/conversation/conversation';
import { endNote, endNoteKey } from '@volant/domain/conversation/permissions';
import { shownName, VOLANT_LINE } from '@volant/domain/conversation/sender';
import type { PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import { summarizeMessage } from '@volant/domain/transitions/adhoc';
import { backgroundCounts } from '@volant/domain/list/group';
import { continuesAfterLimit, timedOut, waitsOnLimit } from '@volant/domain/transitions/limit';
import { TURN_IN_PROGRESS } from '@volant/domain/transitions/starts';
import { REFUSAL } from '@volant/shared/routes/route';
import { messageTags, stripMessageTags } from '@volant/shared/conversation/messageTags';
import { withoutTagLines } from '@volant/shared/conversation/questions';
import { parseReply } from '@volant/shared/conversation/replyTags';
import type { BackgroundCounts, EarlierReply, NativeRequest, ServerRequest, SessionModelView, SessionModesView, SessionRead, SessionView as PageSessionView, WaitingSession, COMMANDS } from '@volant/shared/routes/sessionRoutes';
import { ARTIFACT_NAME, ARTIFACT_SEGMENT, AnnouncedArtifacts, artifactFile, artifactName, inGit } from './artifacts.js';
import { ConversationLog, settleDelivery } from './conversationLog.js';
import type { DeliveryEvidence } from '@volant/domain/conversation/delivery';
import { commandsOf, firstOfName } from './commandFolder.js';
import type { ConversationDeps } from './conversationLog.js';
import { ARTIFACT, HELLO, MESSAGE, REPLY, SCOPE, SESSION, STATE, TURN_CHAPTERS, UNREAD, WORK_ITEM } from '@volant/shared/routes/pageEvents';
import type { ArtifactChange, Hello } from '@volant/shared/routes/pageEvents';
import type { PageEvents, Send } from '../page/pageEvents.js';
import { TOOL_CALLS_FIRST, TOOL_CALLS_MORE } from '@volant/shared/routes/conversationRoutes';
import type { ConversationHistoryRequest, MessageHold, MessageSender as ShownSender, Send as SendInput, ToolCallsRequest, TurnView, CONVERSATION_HISTORY, CONVERSATION_TOOL_CALLS, SEND } from '@volant/shared/routes/conversationRoutes';
import { chapterCalls, chapterCounts, turnChapters } from '@volant/domain/conversation/chapters';
import type { ChapterCount, TurnChapters } from '@volant/domain/conversation/chapters';
import type { CurrentSpan, Seen, SEEN } from '@volant/shared/routes/selectionRoutes';
import type { RequestAnswer, Restart, ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import type { ReplyTo } from '../routes/routeHandler.js';
import type { ArtifactFile } from '../routes/fileReplies.js';
import type { Artifact } from './artifacts.js';
import { inTurn, switchTarget } from '@volant/domain/harnesses/models';
import type { HarnessModels, SessionChoice, SwitchFields } from '@volant/shared/models';
import { ignorePaused, Paused } from '../activity.js';
import type { Activity } from '../activity.js';
import { artifactMime } from '../files/artifactFiles.js';
import { LOCAL_RAW_MAX_BYTES, localTarget } from '../files/localFiles.js';
import { closeSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { openFileSync } from '../files/openFile.js';
import { inVolantFolder, realPathSync } from '../files/realPath.js';
import type { ChildResults } from './childResults.js';
import type { PageScope, PageScopes, SessionScope, WorkItemScope } from '../access/pageScopes.js';
import { SessionTitles } from './sessionTitles.js';
import { APPROVED_PROMPT } from '@volant/domain/transitions/approval';
import type { PromptUnsentDelivery, PromptUnsentEvent } from '@volant/domain/transitions/approval';

/** What a conversation poll is, as a restart onto a new build or a stopping server names it while it waits. */
const CONVERSATION_READ = 'conversations are being read';

/** How often the server polls harness adapters for conversation changes. */
export const CONVERSATION_POLL_MS = 300;

/** Items a window's `hello` and each `history` page carry. */
export const PAGE_ITEMS = 100;
/** The least time between two `turn-chapters` events of one session, so a burst of changes sends one. */
export const TURN_CHAPTERS_MS = 250;
/** The least time between two reads of a running session's tool calls. */
export const LIVE_CALLS_MS = 1_000;
/** A session view's field that a page of protocol 4 built before 2026-12-24 requires, for its context meter. */
const OLDER_PAGE_VIEW = { context: null };
/** How soon messages a harness held, as on a menu in the terminal, are tried again. */
export const HELD_RETRY_MS = 1_000;

/** How a session shows in a window's Conversation view: the page's view of it, with its harness typed, and its kind. */
export interface SessionView extends Omit<PageSessionView, 'harness'> {
  harness?: Harness;
  kind: Session['kind'];
}

/** A message names its work item, so a window that hears one was not sent puts it back in that conversation's draft only. */
export type MessageView = { type: 'message' } & Omit<ConversationMessage, 'transcriptUuid' | 'opId' | 'pastedAt' | 'launch' | 'answers' | 'sender' | 'queued'> & { hold?: MessageHold; sender?: ShownSender };
/**
 * `provisional`: not in the transcript yet, so placed by when it was first seen (`inTranscript`); `unread`: it counts as unread and the operator
 * has not seen it.
 */
export type ReplyView = { type: 'reply'; provisional: boolean; unread: boolean; primaryResponse: string | null } & Omit<ConversationReply, 'workItemId' | 'transcriptUuid' | 'seenAt' | 'primaryResponse'>;
export type ItemView = MessageView | ReplyView;

/**
 * The state History shows at its top: its work item's latest from a session that is not a child, or the migration, whichever session the
 * page shows. `stale` is `'session'` once a newer session of its work item started (`stateStale`).
 */
export interface StateView {
  id: string;
  sessionId: string | null;
  at: number;
  headline: string;
  stale: 'session' | null;
  /** The writing session's short ID, as History shows it (a Codex thread ID's last 8 characters), and when it ended; null without one. */
  shortId: string | null;
  endedAt: number | null;
}

/** An artifact of the window's work item, by its name `@<id>/<file name>`. */
export type ArtifactView = Artifact;

/** `state` as the page shows it, with `shown`, its session's harness view, giving the session's short ID, and its work item's latest session. */
export function stateView(state: ConversationState, session: Session | null, latestSessionId: string | null, shown: HarnessSessionView | null): StateView {
  return {
    id: state.id,
    sessionId: state.sessionId,
    at: state.at,
    headline: state.headline,
    stale: stateStale(state, latestSessionId),
    shortId: shown?.displayId ?? null,
    endedAt: session?.endedAt ?? null,
  };
}

/** A choice Send applies to a session (`#planChoice`): its model switch and permission mode, each null where it stays, and whether one restart carries it. */
interface PlannedChoice {
  switch: ModelSwitch | null;
  mode: string | null;
  restarts: boolean;
  consent: Restart;
}

function sessionType(kind: Session['kind'], standalone: boolean): string {
  return kind === 'setup' ? t('session.kind.setup.label') : kind === 'child' ? t('session.kind.child.label') : standalone ? t('session.kind.interactive.label') : t('session.kind.task.label');
}

/** `session` as the page's composer and dropdown show it, from `shown`, its harness's view of it; its limit's next attempt only where the server `continues` it. */
export function sessionView(session: Session, shown: HarnessSessionView, current: boolean, standalone = false, continues = false): Omit<SessionView, 'interactions'> {
  const state = session.state === 'failed' ? 'idle' : session.state;
  const waitingFor = shown.waitsOn;
  // A message to an ended session resumes it first, unless its start never gave it an ID or its harness cannot resume it (`messageResumes`).
  const reason = shown.noMessages ?? (session.state !== 'ended' ? null : session.nativeSessionId === null ? t('session.neverStarted.error') : shown.messageResumes ? null : t('harness.cannotResume.note'));
  const conversation = reason === null ? 'full' : 'none';

  return {
    harness: session.harness,
    id: session.id,
    kind: session.kind,
    title: `${sessionType(session.kind, standalone)} ${session.shortId ?? session.id}`,
    state,
    waitingFor,
    launch: session.launchId ?? null,
    current,
    conversation,
    reason,
    limit: limitOf(session, shown, continues),
    background: backgroundCounts(session),
    modes: {
      active: activeModes(shown.modes),
    },
  };
}

/** The `artifact` event of an artifact added, changed or removed. */
function artifactChange(change: { artifact: Artifact } | { path: string; removed: true }): ArtifactChange {
  return 'artifact' in change ? { artifact: change.artifact } : { artifact: { path: change.path }, removed: true };
}

/**
 * When a held session waiting on its limit resumes: Claude Code's own reset when it waits itself, else the server's next attempt while the
 * server `continues` it and that attempt does not time out.
 */
function limitOf(session: Session, shown: HarnessSessionView, continues: boolean): { until: number; retry: boolean; throttle?: boolean } | null {
  const limit = session.rateLimit;

  if (limit == null || !waitsOnLimit(session) || !shown.held) {
    return null;
  }

  const throttle = limit.kind === 'throttle' ? { throttle: true } : {};

  if (limit.cli && limit.resetsAt !== null && limit.attempts === 0) {
    return { until: limit.resetsAt, retry: false, ...throttle };
  }

  return continues && !timedOut(limit, limit.nextAt) ? { until: limit.nextAt, retry: limit.resetsAt === null || limit.attempts > 0, ...throttle } : null;
}

export function itemView(item: { type: 'message' } & ConversationMessage): MessageView;
export function itemView(item: { type: 'reply' } & ConversationReply): ReplyView;
export function itemView(item: ({ type: 'message' } & ConversationMessage) | ({ type: 'reply' } & ConversationReply)): ItemView;
export function itemView(item: ({ type: 'message' } & ConversationMessage) | ({ type: 'reply' } & ConversationReply)): ItemView {
  const { transcriptUuid: _transcriptUuid, ...view } = item;

  if (view.type === 'message') {
    // The page reads which questions a message answered from the questions view (`QuestionsView.answers`); a stored sender is not the page's,
    // which `#messageView` names.
    const { opId: _opId, pastedAt: _pastedAt, launch: _launch, answers: _answers, sender: _sender, queued: _queued, ...message } = view;

    return { ...message, provisional: !inTranscript(item) } as ItemView;
  }

  const { seenAt, workItemId: _workItemId, primaryResponse, ...reply } = view;

  return { ...reply, primaryResponse: primaryResponse ?? null, provisional: !inTranscript(item), unread: seenAt === null && countsUnread(reply) };
}

/** Before the native ID in a record item's ID on the page (`recordView`), which is also the cursor to the items before it. */
const RECORD_ID = 't-';

/** An item read from a session's harness record as the page shows it: never unread, and its questions as text, as no card asks them any more. */
function recordView(session: Session, item: RecordItem, ord: number): ItemView {
  const shared = { id: `${RECORD_ID}${item.nativeId}`, sessionId: session.id, at: item.at, ord, provisional: false, withdrawn: false };

  if (item.type === 'message') {
    return { type: 'message', ...shared, workItemId: session.workItemId, origin: 'terminal', text: stripMessageTags(item.text), delivery: null, error: null };
  }

  const { kind, opening, primaryResponse } = parseReply(withoutTagLines(item.text));

  return { type: 'reply', ...shared, kind: item.aside === true ? 'aside' : kind, answers: null, opening, source: 'transcript', unread: false, primaryResponse: item.aside === true ? null : primaryResponse };
}

/** A turn as the page shows it: without the items and native IDs the server reads its calls by. */
export function turnView({ itemIds: _, native: __, ...turn }: TurnChapters): TurnView {
  return turn;
}

/** The slot a page's last sent chapters of a session's turn are kept in (`PageEvents.remember`). */
function chapterSlot(sessionId: string, turnId: string): string {
  return `chapters ${sessionId} ${turnId}`;
}

/**
 * When each session was its work item's session: each starts each time it became current (`currents`: its insert, then each reply that picked
 * it) and ends when another became current. So an artifact is shown in the timeline of the session that was current when it was written,
 * whichever started first. The store's `currents` rise per work item, so two sessions never become current at the same time.
 */
export function currentSpans(sessions: ReadonlyArray<Pick<Session, 'id' | 'startedAt' | 'currents'>>): Map<string, CurrentSpan[]> {
  const became = sessions.flatMap((one) => (one.currents ?? [one.startedAt]).map((at) => ({ id: one.id, at }))).sort((a, b) => a.at - b.at);
  const spans = new Map<string, CurrentSpan[]>(sessions.map((one) => [one.id, []]));

  became.forEach(({ id, at }, index) => {
    const next = became.slice(index + 1).find((one) => one.id !== id);
    const own = spans.get(id)!;
    const last = own.at(-1);

    // A start or pick while it is still current continues its span.
    if (last !== undefined && (last.to === undefined || last.to > at)) {
      return;
    }

    own.push({ from: at, ...(next === undefined ? {} : { to: next.at }) });
  });

  return spans;
}

/** An earlier session of a page's dropdown entry, which the page can open; a reply in it makes it current. */
export interface SessionEntry {
  sessionId: string;
  /** Its name on the dropdown (`#sessionName`). */
  title: string;
  state: SessionView['state'];
  startedAt: number;
  harness?: Harness;
  /** When it was the work item's session, oldest first (`currentSpans`). */
  spans?: CurrentSpan[];
  /** For a child session, its parent's ID and name on the page (`shownName`). */
  parentId?: string;
  parentName?: string;
  /** Its latest stage; left out with none. */
  stage?: string;
}

/** The selected work item's entry in the view's dropdown: the work item by its current session, and its earlier sessions. */
export interface WorkItemEntry {
  workItemId: number;
  title: string;
  sessionId: string | null;
  state: SessionView['state'] | null;
  conversation: SessionView['conversation'] | null;
  unread: number;
  /** The current session's harness; left out with no session or from an older session record. */
  harness?: Harness;
  /** On the web page, the current session's name as its CLI gives it, else its first message, else its session type; left out with no session. */
  sessionTitle?: string;
  /** On the web page, when the current session was the work item's session, oldest first (`currentSpans`); left out with no session. */
  sessionSpans?: CurrentSpan[];
  /** The current session's latest stage; left out with none. */
  stage?: string;
  /** On the web page, the work item's earlier sessions, newest first; left out when it has none. */
  sessions?: SessionEntry[];
}

/** The scope a window is sent, with its work item's entry; null with no work item selected or one that is gone. */
export type ScopeView = PageScope & { workItem: WorkItemEntry | null };

/** The `opId` prefix of the usage-limit continue, Volant Code's own text, which never goes back to a composer. */
const LIMIT_OP = 'limit-';
/** Whether a message not sent goes back to a composer: the operator's, not another session's, an approved prompt, which its Approve offers again, or Volant Code's own, as the usage-limit continue. */
const toComposer = (message: ConversationMessage): boolean => !fromAnotherSession(message) && message.opId?.startsWith(LIMIT_OP) !== true && message.opId?.startsWith(APPROVED_PROMPT) !== true;
/** Why a message a stopped server left waiting waits until its harness knows the session's requests again. */
const RECONNECTING = 'Volant Code is reconnecting to the session';
/** How long a restored message waits for its harness to know the session's requests before it is given back. */
const RECONNECT_MS = 60_000;

/** A card's answer message, with the answers it gives and the dismissals it tells. */
export interface AnswerText {
  text: string;
  answers: MessageAnswer[];
  dismissals: Array<{ replyId: string; slug: string }>;
}

/** The sessions' questions as the service uses them (`Questions`): told of each message and reply and of the dismissals a message tells, and asked what a message answers. */
export interface ConversationQuestions {
  itemChanged(sessionId: string, change: { type: 'message'; message: ConversationMessage } | { type: 'reply'; reply: ConversationReply }): void;
  /** The answer message for a card's Send, or why not. */
  answerText(sessionId: string, given: ReadonlyArray<{ card: string; slug: string; letters: string[]; other: string }>): AnswerText | { refused: string };
  /** The session's questions changed outside its items, as when its conversation is gone. */
  changedNow(sessionId: string): void;
  /** What a typed or dictated message answers. */
  resolveTyped(sessionId: string, text: string, via: MessageAnswer['via']): MessageAnswer[];
  /** A card's answer message `messageId` told these dismissals. */
  told(sessionId: string, dismissals: AnswerText['dismissals'], messageId: string): void;
  /** Message `messageId` was not sent, so the dismissals it told are untold. */
  notSent(sessionId: string, messageId: string): void;
}

export interface ConversationServiceDeps {
  /** The registered harnesses' adapters by harness ID, given where they write each session's conversation; each serves its harness's sessions. */
  adapters?(changed: ConversationChanged, sink: (session: Session) => ConversationSink, sessionLog: (session: Session) => SessionLog, delivery: ConversationPorts['delivery']): ReadonlyMap<string, ConversationAdapter>;
  conversations: ConversationStore &
    ConversationDeps['store'] &
    Pick<Store['conversations'], 'openMessages' | 'firstMessageText' | 'conversation' | 'hasEarlier' | 'prunedAfter' | 'keptNotes' | 'ownItems' | 'turnCalls' | 'setTurnCalls' | 'stageReports' | 'nativeIds' | 'unreadCount' | 'markSeen' | 'reply' | 'latestState' | 'workItemState' | 'messageByOpId' | 'addMessage' | 'message' | 'updateMessage' | 'deleteMessage' | 'artifacts' | 'announceArtifact'>;
  sessions: Pick<Store['sessions'], 'session' | 'sessionsFor' | 'activeSessions'>;
  work: Pick<Store['work'], 'workItem' | 'ticket'>;
  /** The server's running operations: each typed message runs under it from when it is stored until its outcome. */
  activity: Activity;
  pageScopes: Pick<PageScopes, 'isPage' | 'listing' | 'scope' | 'showing'>;
  /** The page's events, which the service registers its `hello` part with and sends its events through. */
  pageEvents: Pick<PageEvents, 'changed' | 'forget' | 'hello' | 'isOpen' | 'keys' | 'notify' | 'pages' | 'register' | 'remember'>;
  questions: ConversationQuestions;
  /** Each harness's reader of the names its CLI gives sessions, by the harness's ID. */
  titles: ReadonlyMap<string, TitleReader>;
  input: HeldInput;
  now(): number;
  newId(): string;
  /** A state was stored from a reply, which the list row shows. */
  stateAdded?(): void;
  /** What Volant Code asks the operator to decide in the session's conversation: its message held for the operator's Allow (`SessionCommands.serverRequests`). */
  serverRequests?(session: Session): ServerRequest[];
  /** A message was added to session `sessionId` of a work item's conversation, whose first titles a session work item. */
  messageAdded?(workItemId: number, sessionId: string, text: string): void;
  /** Resumes an ended Codex app-server session before a message typed to it is sent; why not, or null. */
  resume?(sessionId: string): Promise<string | null>;
  /** Tells the flow that a message carrying an approved prompt did not surely reach its session (`prompt-unsent`). */
  promptUnsent?(event: Omit<PromptUnsentEvent, 'type'>): void;
  /** Makes an earlier session of the work item its session, before a reply in it is sent (`pick-session`): why not, or null. */
  pick?(workItemId: number, sessionId: string): string | null;
  /** Settles once the stops and releases in the session's lane have ended; null while none is pending. */
  ending?(sessionId: string): Promise<void> | null;
  /** Something the page's list shows changed: a work item's entry, which its row shows. */
  listChanged?(): void;
  /** A session as its harness shows it: its short ID, whether it takes messages, and why not. */
  harnessView(session: Session): HarnessSessionView;
  /** The Volant Code folder, where an artifact tag makes only the files in its artifact folder artifacts, since it holds the server's keys and sign-ins. */
  volantFolder?: string;
  /** Hears each file an artifact tag named, by real path, with its session's folder, so Explore learns its ignored folder (`learnExplorerFolder`). */
  artifactTagged?(cwd: string, real: string): void;
  /** Child sessions' results, which follow their conversations and states (`ChildResults`). */
  results?: Pick<ChildResults, 'check' | 'announced' | 'lost'>;
  permissionModes?(session: Session): readonly string[] | undefined;
  recordPermissionMode?(sessionId: string, mode: string): void;
  /** The command folders of the session's repository and project, in that order. */
  commandFolders?(session: Session): Promise<string[]>;
  /** A harness's name and its model list as detection last read it (null before one was read), which a switch in a session is checked against. */
  models?(harness: string): { label: string; list: HarnessModels | null };
  /**
   * Stops the session's process and resumes it in its mode, in permission mode `mode` where one is given, ending what `consent` agreed to: one
   * restart for the whole choice. `to`, where given, is recorded on the session's `launch` once the stop has begun, so the resume starts on it.
   * Why not, or null.
   */
  restart?(sessionId: string, launch: string | null, to: ModelSwitch | null, mode: string | null, consent: Restart, recheck: () => string | null): Promise<{ error: string } | null>;
  /** Records `to` on the ended session's `launch` as its model choice, which its resume starts on. */
  record?(sessionId: string, launch: string | null, to: ModelSwitch): void;
  /** Whether a resume of the session runs in its lane now. */
  resuming?(sessionId: string): boolean;
  log(line: string, level?: LogLevel): void;
}

/**
 * The conversation layer in the server: it follows every live session's conversation through its harness's
 * adapter, keeps the conversation in the store, and serves each window the conversation of its own work item's current session only.
 */
export class ConversationService {
  readonly #adapters: ReadonlyMap<string, ConversationAdapter>;
  /** The artifacts each work item shown on a page follows, by work item. */
  readonly #artifacts = new Map<number, AnnouncedArtifacts>();
  #timer: NodeJS.Timeout | null = null;
  readonly #polling = new Set<ConversationAdapter>();
  /** The polls running, which `stop` waits for, as they read and write the store after their harness reads. */
  readonly #polls = new Set<Promise<void>>();
  /** A session's conversation log, for the notes the service writes itself. */
  readonly #noteLog: (session: Session) => ConversationLog;
  /** The name each CLI gives a session, which the page's dropdown shows. */
  readonly #titles: SessionTitles;
  /** `SessionTitles.version` as the page's dropdowns were last sent it. */
  #titlesSent = 0;
  #closed = false;
  /** The sessions whose turns' chapters may have changed, each with the timer that sends them (`TURN_CHAPTERS_MS`). */
  readonly #chapterTimers = new Map<string, NodeJS.Timeout>();
  /** The sessions whose finished turns' counts are being read from their harnesses' records. */
  readonly #counting = new Set<string>();
  /** The tool calls of each session in a turn, as last read while it runs, for its turns with no counts stored yet. */
  readonly #liveCalls = new Map<string, RecordCall[]>();
  /** The sessions whose tool calls may have changed since they were last read. */
  readonly #callsDue = new Set<string>();
  /** The sessions whose tool calls are being read or were just read, each with the timer that lets the next read start (`LIVE_CALLS_MS`). */
  readonly #callsPaced = new Map<string, NodeJS.Timeout | null>();

  constructor(private readonly deps: ConversationServiceDeps) {
    this.#titles = new SessionTitles({ readers: deps.titles });
    const changed: ConversationChanged = (id, change) => this.#changed(id, change);
    const log = (this.#noteLog = (session: Session): ConversationLog =>
      new ConversationLog(session.id, session.workItemId, { store: this.deps.conversations, now: () => this.deps.now(), newId: () => this.deps.newId(), log: (line, level) => this.deps.log(line, level), onChange: (change) => changed(session.id, change), child: session.kind === 'child' }));
    this.#adapters = deps.adapters?.(changed, log, log, (sessionId, ids, evidence) => this.delivery(sessionId, ids, evidence)) ?? new Map();

    // A message waiting in its session's queue, nothing of it handed to its harness, goes back in the queue (`start`); any other open one may have
    // been typed, so it is settled from the transcript and the screen. Each session's waiting messages wait for both, in the order they were sent.
    for (const message of deps.conversations.openMessages()) {
      // An approved prompt is never put back: `start` settles it not sent, so its work item offers Approve again.
      const waiting = message.delivery === 'open' && message.pastedAt === null && message.queued != null && message.opId?.startsWith(APPROVED_PROMPT) !== true;
      const into = waiting ? this.#restoring : this.#leftOpen;

      into.set(message.sessionId, [...(into.get(message.sessionId) ?? []), message]);
    }

    deps.pageEvents.register({ read: (key) => this.#readShown(key), hello: (key) => this.#hello(key), opened: (key, send) => this.#opened(key, send), closed: () => this.#followArtifacts() });
  }

  /**
   * Typed messages a stopped server left being typed, by session, settled once a window shows the session, as when a page selects it, so a
   * message that was not sent reaches a composer.
   */
  readonly #leftOpen = new Map<string, ConversationMessage[]>();
  /** Messages a stopped server left that were settled not sent while no window showed their session, by session, given back when one does. */
  readonly #toGiveBack = new Map<string, ConversationMessage[]>();
  /** Messages a stopped server left waiting in their session's queue, by session, until `start` puts them back in it. */
  readonly #restoring = new Map<string, ConversationMessage[]>();
  /**
   * Messages a stopped server left waiting with a choice, by session: only that server held the choice, so each is settled not sent once a window
   * shows the session, which takes its text back; the session's later messages wait until then.
   */
  readonly #choicesLeft = new Map<string, ConversationMessage[]>();
  /** The sessions' groups of left-open messages being settled, by session; the session's waiting messages go once none is. */
  readonly #resolving = new Map<string, number>();
  /** Messages a stopped server left waiting that this server put back in their queue: they go once their harness knows the session's requests. */
  readonly #restored = new Set<string>();
  /** Restored messages their session refused while no window showed it, by session, with why: settled not sent once a window does. */
  readonly #refusedLeft = new Map<string, Array<{ id: string; error: string }>>();
  /** When `start` put them back, from which they wait at most `RECONNECT_MS` for their harness. */
  #restoredAt = 0;

  start(): void {
    // An approved prompt a stopped server never pasted is settled not sent now, not when a window opens its session, so its work item says so.
    for (const [sessionId, messages] of this.#leftOpen) {
      const unpasted = messages.filter((message) => message.pastedAt === null && message.opId?.startsWith(APPROVED_PROMPT) === true);
      const rest = messages.filter((message) => !unpasted.includes(message));

      if (rest.length === 0) this.#leftOpen.delete(sessionId);
      else this.#leftOpen.set(sessionId, rest);
      for (const message of unpasted) this.#delivered(message.id, { delivery: 'not-sent', error: t('session.restartedUntypedPrompt.error') });
    }

    // Each session's queue is whole before any of it goes, so the operator's messages still go before other sessions'.
    this.#restoredAt = this.deps.now();
    for (const messages of this.#restoring.values()) this.#restore(messages);
    this.#restoring.clear();

    // Messages sent before this start waited for the restored ones.
    this.#pumpAll();
    this.#timer ??= setInterval(() => void this.poll(), CONVERSATION_POLL_MS);
    this.#timer.unref();
  }

  /**
   * Puts a session's messages a stopped server left waiting back in its queue, as messages their harness held: each goes once nothing holds it, to
   * the launch it was given to. One with a choice waits for a window (`#choicesLeft`); the usage-limit continue, whose check that server held, is
   * not sent.
   */
  #restore(messages: ConversationMessage[]): void {
    const sessionId = messages[0]!.sessionId;
    const choices = messages.filter((message) => message.queued?.choice === true);

    this.deps.log(`session ${sessionId}: message${messages.length === 1 ? '' : 's'} ${messages.map((one) => one.id).join(', ')} waited when the previous server stopped; checking whether to queue ${messages.length === 1 ? 'the message' : 'the messages'} again`);
    if (choices.length > 0) this.#choicesLeft.set(sessionId, choices);

    for (const message of messages) {
      const session = this.deps.sessions.session(sessionId);

      if (message.queued?.choice === true) continue;
      if (message.queued?.guard === true) {
        this.#delivered(message.id, { delivery: 'not-sent', error: t('session.restartedUntyped.error') });
      } else if (session === null) {
        this.#restored.add(message.id);
        this.#delivered(message.id, { delivery: 'not-sent', error: t('conversation.timeline.ended.note') });
      } else {
        this.#restored.add(message.id);
        this.#dispatch(session, message, { command: message.queued?.command === true, restored: true });
      }
    }
  }

  /**
   * A message the stopped server was typing is never typed again: one never pasted is not sent; a pasted one is sent when the transcript has it or
   * the input box no longer holds it, and not sent when the box still holds it, which is cleared, only in the launch it was typed into.
   * One not sent goes back to the composer of the windows showing the session, since this server does not
   * know which window sent it.
   */
  #settleLeftOpen(messages: ConversationMessage[]): void {
    const message = messages[0]!;
    const session = this.deps.sessions.session(message.sessionId);
    const giveBack = (outcome: DeliveryOutcome): void => {
      for (const one of messages) {
        this.#delivered(one.id, outcome, true);
      }
    };

    this.deps.log(`session ${message.sessionId}: message${messages.length === 1 ? '' : 's'} ${messages.map((one) => one.id).join(', ')} ${messages.length === 1 ? 'was' : 'were'} being sent when the previous server stopped; checking the transcript and the screen for ${messages.length === 1 ? 'the message' : 'the messages'}`);

    if (session === null) { giveBack({delivery:'not-sent',error:t('session.restartedUntyped.error')}); return; }
    // The input box holds the message as it was typed, with its tags; messages typed as one, joined.
    const adapter = this.#adapter(session);

    if (adapter === undefined) {
      giveBack({ delivery: 'uncertain', error: t('session.messageUnchecked.error') });
      return;
    }

    const typed = adapter.joinMessages === undefined ? typedText(message) : adapter.joinMessages(messages);
    const sessionId = message.sessionId;

    // The session's waiting messages go once every group has its outcome.
    this.#resolving.set(sessionId, (this.#resolving.get(sessionId) ?? 0) + 1);
    const release = (): void => {
      const left = (this.#resolving.get(sessionId) ?? 1) - 1;

      if (left > 0) this.#resolving.set(sessionId, left);
      else this.#resolving.delete(sessionId);
    };

    // The settling can clear the input box, so a server restart waits for it until each message has its outcome; one the paused server refuses is
    // settled once it resumes, the session's waiting messages still behind it, or by the next server.
    void this.deps.activity
      .run('a message is being sent', () => {
        const outcomes = Promise.all(messages.map((one) => new Promise<void>((done) => this.#sending.set(one.id, done))));

        adapter.resolve(message, typed, giveBack, {
          check: () => this.#check(message.sessionId, message.launch ?? null),
          reserve: () => this.deps.input.reserve(message.sessionId, message.launch ?? null, 'send'),
        });

        return outcomes;
      })
      .then(
        () => {
          release();
          this.#pump(sessionId);
        },
        (error: unknown) => {
          if (!(error instanceof Paused)) {
            release();
            this.deps.log(`session ${sessionId}: could not find out whether the messages that the previous server was sending were received: ${plainError(error)}`, 'warn');
            this.#pump(sessionId);
            return;
          }

          this.deps.activity.whenResumed(() => {
            const current = messages.map((one) => this.deps.conversations.message(one.id)).filter((one): one is ConversationMessage => one !== null && (one.delivery === 'open' || one.delivery === 'uncertain'));

            release();
            if (current.length > 0 && !this.#closed) this.#settleLeftOpen(current);
            else this.#pump(sessionId);
          });
        },
      );
  }

  /** Stops polling and ends the running sends, resolving once no poll still runs, so the store can close after it. */
  async stop(): Promise<void> {
    this.#closed = true;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }

    clearTimeout(this.#retry ?? undefined);
    this.#retry = null;
    for (const timer of this.#chapterTimers.values()) clearTimeout(timer);
    this.#chapterTimers.clear();
    for (const timer of this.#callsPaced.values()) if (timer !== null) clearTimeout(timer);
    // Messages still queued stay open in the store, marked `queued`, which the next server puts back in its queue.
    this.#waiting.clear();
    this.#starts.clear();
    this.#holds.clear();

    for (const artifacts of this.#artifacts.values()) {
      artifacts.close();
    }

    this.#artifacts.clear();
    // Each adapter closes even when one before it fails, so a failed close leaves no other adapter's watcher running.
    for (const adapter of this.#adapters.values()) {
      try {
        adapter.close();
      } catch (error) {
        this.deps.log(`conversation: an adapter did not close: ${String(error)}`, 'warn');
      }
    }

    // A send still running records no outcome now, so it ends here rather than hold the server's activity; the next server settles its message.
    for (const done of this.#sending.values()) done();
    this.#sending.clear();
    await Promise.allSettled(this.#polls);
  }

  /**
   * Polls each harness independently; an unfinished poll skips its next tick. A poll runs as an operation a server restart waits for, and a tick
   * while the server is paused for a restart or stopping reads nothing.
   */
  async poll(): Promise<void> {
    if (this.#closed) return;
    const polled = this.deps.activity.run(CONVERSATION_READ, () => this.#pollOnce()).catch(ignorePaused);

    this.#polls.add(polled);

    try {
      await polled;
    } finally {
      this.#polls.delete(polled);
    }
  }

  async #pollOnce(): Promise<void> {
    await Promise.all([...this.#adapters].map(async ([harness, adapter]) => {
      if (this.#polling.has(adapter)) return;
      this.#polling.add(adapter);
      // Each harness's reads fail and recover on their own.
      const key = `conversation-read-${harness}`;
      try {
        const sessions = this.deps.sessions.activeSessions().filter((session) => session.harness === harness);
        await adapter.poll(sessions);
        // A native action such as approving a plan can change the mode without a chip request.
        for (const session of sessions) {
          const mode = adapter.permissionsConfig?.current?.(session);
          if (!mode || mode === session.permissionMode || session.state === 'starting') continue;
          const fresh = this.deps.sessions.session(session.id);
          if (!fresh || fresh.state === 'ended' || fresh.launchId !== session.launchId || fresh.permissionMode !== session.permissionMode) continue;
          if (!this.#permissionView(fresh)?.choices.includes(mode)) continue;
          this.deps.recordPermissionMode?.(session.id, mode);
          this.sessionsChanged();
        }
        this.#repeated.recovered(key, 'sessions: conversations readable again');
      } catch (error) { this.#repeated.warn(key, `sessions: could not read conversations: ${plainError(error)}`); }
      finally { this.#polling.delete(adapter); }
    }));
    this.#titlesChanged();
  }

  /**
   * Sends each page its dropdown again when a CLI renamed a session it lists, as Claude Code's /rename or its own title, or Codex's thread name,
   * since the page was last sent it.
   */
  #titlesChanged(): void {
    if (this.#closed) return;
    for (const key of this.deps.pageEvents.pages()) {
      const id = this.deps.pageScopes.scope(key)?.workItemId;
      if (id != null) for (const session of this.deps.sessions.sessionsFor(id)) this.#titles.title(session);
    }

    if (this.#titles.version !== this.#titlesSent) {
      this.#titlesSent = this.#titles.version;
      this.workItemChanged();
    }
  }

  /** Whether `item` is a session work item, whose task sessions are named interactive. */
  #standalone(item: WorkItem | null): boolean {
    const ticket = item === null ? null : this.deps.work.ticket(item.ticketId);

    return item !== null && ticket !== null && isSession(item, ticket);
  }

  /**
   * A session's name on the page's dropdown: a child's own (`#shownName`), as its first message is its parent's; else the one its CLI gives it
   * (`SessionTitles`), else the one its title report gives it, else, until it has one, the operator's first message in it that
   * stands, cut to its first sentence as a new conversation's title is, else its session type; never its ID, which for a Codex thread is a long
   * UUID.
   */
  #sessionName(session: Session, standalone: boolean): string {
    if (session.kind === 'child') return this.#shownName(session);

    return this.#titles.title(session) ?? session.title ?? (summarizeMessage(this.deps.conversations.firstMessageText(session.id) ?? '') || sessionType(session.kind, standalone));
  }

  /** Reads the conversations of these sessions at once, between polls, so a turn's last reply is in the store when its end is decided. */
  readNow(sessionIds: readonly string[]): void {
    if (this.#closed) return;
    for (const id of sessionIds) {
      const session = this.deps.sessions.session(id);
      if (session !== null) this.#adapter(session)?.readNow?.(session);
    }
  }

  /**
   * Reads the conversation of a session whose replies may be held back and only read asynchronously, as a Codex thread's before its history is
   * imported; null when nothing is held back, so its turn's end can be decided now. The read runs as an operation a server restart
   * waits for, as a poll does; while the server is paused for a restart or stopping it reads nothing, so no read outlives the store.
   */
  catchUp(sessionId: string): Promise<void> | null {
    const session = this.#closed ? null : this.deps.sessions.session(sessionId);
    const adapter = session === null ? undefined : this.#adapter(session);
    const read = adapter?.catchUp?.bind(adapter);
    return session === null || adapter?.pending?.(session) !== true || read === undefined ? null : this.deps.activity.run(CONVERSATION_READ, () => read(session)).catch(ignorePaused);
  }

  /** The adapter of the session's harness, for answering its permission requests; none for a session its harness takes no messages for. */
  adapter(session: Session): ConversationAdapter | undefined {
    return this.#adapter(session);
  }

  /** Whether the server continues the session after its limit (`continuesAfterLimit`), so the page may show its next attempt. */
  #continuesAfterLimit(session: Session): boolean {
    const item = this.deps.work.workItem(session.workItemId);

    return item !== null && continuesAfterLimit(session, item, this.deps.sessions.sessionsFor(item.id).at(-1)?.id, this.deps.work.ticket(item.ticketId)?.snoozed === true);
  }

  /** The adapter of the session's harness; none for a session its harness takes no messages for, as one it does not hold or one of a harness not registered. */
  #adapter(session: Session): ConversationAdapter | undefined { return this.deps.harnessView(session).noMessages === null ? this.#adapters.get(session.harness) : undefined; }

  /** The prompts of the session the page answers: its permission requests, and its native requests, null for one that has none by its mode or harness. */
  #prompts(session: Session, adapter = this.#adapter(session), shown = this.deps.harnessView(session)): { permissions: PermissionRequest[]; requests: NativeRequest[] | null } {
    return { permissions: adapter?.permissions?.open(session) ?? [], requests: (runsIn(shown, 'structured') ? adapter?.requests?.(session) : undefined) ?? null };
  }

  #view(session: Session, standalone = this.#standalone(this.deps.work.workItem(session.workItemId))): SessionView {
    const adapter = this.#adapter(session);
    const shown = this.deps.harnessView(session);
    // A prompt in the terminal comes from a session in terminal mode, only when its adapter reads the prompts its sessions show.
    const { permissions, requests } = this.#prompts(session, adapter, shown);
    const prompts = runsIn(shown, 'terminal') && adapter?.prompts !== undefined ? shown.pending : [];
    // A permission prompt the session waits on shows as its card, not as a prompt in its terminal; a question it waits on keeps its prompt.
    const carded = permissions.length > 0 && shown.waitsOn === 'permission';
    const interactions = [...(requests ?? []), ...(carded ? prompts.filter((one) => one.shape !== 'terminal-prompt') : prompts)];
    const activity = session.state === 'running' ? (adapter?.activity?.(session) ?? null) : null;
    const turnWarning = session.state === 'running' ? (adapter?.turnWarning?.(session) ?? null) : null;
    const model = this.#modelView(session);
    const permissionMode = this.#permissionView(session);
    const held = this.deps.serverRequests?.(session) ?? [];
    const serverRequests = held.filter((one) => one.kind === 'message-approval');
    const newWorkRequests = held.filter((one) => one.kind === 'new-approval');
    const parent = session.parentId == null ? null : this.deps.sessions.session(session.parentId);
    const view = { ...sessionView(session, shown, true, standalone, this.#continuesAfterLimit(session)), ...(this.gone(session.id) ? { gone: true, conversation: 'none' as const, reason: t('session.recordGone.note', { harness: this.deps.models?.(session.harness).label ?? session.harness }) } : {}), ...(parent === null ? {} : { parent: { id: parent.id, name: this.#shownName(parent) } }), ...OLDER_PAGE_VIEW, interactions, ...(permissionMode === undefined ? {} : { permissionMode }), ...(permissions.length === 0 ? {} : { permissions }), ...(serverRequests.length === 0 ? {} : { serverRequests }), ...(newWorkRequests.length === 0 ? {} : { newWorkRequests }), ...(activity === null ? {} : { activity }), ...(turnWarning === null ? {} : { turnWarning }), ...(model === null ? {} : { model }) };
    // An adapter with native requests says why the session cannot take a message now.
    if (adapter === undefined || requests === null) return view;
    return { ...view, reason: adapter.cannotSend(session) ?? view.reason };
  }

  #permissionView(session: Session): PageSessionView['permissionMode'] {
    const adapter = this.#adapters.get(session.harness);
    const settings = adapter?.permissionsConfig;
    const view = this.deps.harnessView(session);
    const restart = !runsIn(view, 'structured');
    const choices = settings?.modes?.(session) ?? this.deps.permissionModes?.(session);
    if (settings === undefined || choices === undefined) return undefined;
    const restarts = restart ? [] : choices.filter((mode) => settings.restarts?.(session, mode) === true);
    // An ended session takes a mode for the message that resumes it, unless it cannot resume.
    const refusal = session.state === 'ended'
      ? sessionView(session, view, true).reason
      : session.state === 'starting'
      ? t('session.switchOnceRuns.error')
      : view.waitsOn === 'permission' || (adapter?.permissions?.open(session).length ?? 0) > 0
        ? t('session.answerPermissionFirst.error')
        : view.noMessages ?? ((restart || restarts.length > 0) && view.modes.run === 'switch' ? view.modes.switchRefusal : null);
    return { current: (session.state === 'ended' ? null : settings.current?.(session)) ?? session.permissionMode ?? null, choices, restart, ...(restarts.length === 0 ? {} : { restarts }), refusal };
  }

  /**
   * The model a session runs, or an ended one ran, for the composer's chip, from what its harness reports, else its record; the recorded
   * reference while it still runs the recorded ID, so a followed family reads as such; null for one its harness switches nothing of.
   */
  #modelView(session: Session): SessionModelView | null {
    const ended = session.state === 'ended';
    // An ended session's harness is asked even where it takes no message now, so the chip shows what it ran and offers a handoff.
    const models = ended ? this.#adapters.get(session.harness)?.models : this.#adapter(session)?.models;

    if (models === undefined || (!ended && session.launchId == null)) return null;

    const fields = ended ? this.#endedSwitches(session, models) : models.switches(session);
    const recorded = session.launched ?? null;
    // An ended session's resume starts on its record, which a choice sent since may have changed: what its process last reported yields to it.
    const running = ended && recorded !== null ? null : models.running(session);
    const model = running?.model ?? recorded;

    return {
      model,
      effort: running?.effort ?? session.effort ?? null,
      speed: running?.speed ?? session.speed ?? null,
      requested: session.requested != null && recorded !== null && model === recorded ? session.requested : null,
      switches: 'readOnly' in fields ? null : fields,
      readOnly: 'readOnly' in fields ? fields.readOnly : null,
    };
  }

  /**
   * What a pick in an ended session's harness can change: the fields its harness switches, with no process to stop, which its resume starts on;
   * none, with why, for a session that cannot resume.
   */
  #endedSwitches(session: Session, models: ModelSwitching): SwitchFields | { readOnly: string } {
    const why = sessionView(session, this.deps.harnessView(session), true).reason;

    if (why !== null) return { readOnly: why };

    return models.switches(session);
  }

  /**
   * Why the session takes no change of its own settings now: a turn runs in it (`inTurn`), the one rule the page's chip, Send and each step of the
   * change check; null while it is idle, ended or runs only background work.
   */
  #turnRefusal(sessionId: string): string | null {
    const session = this.deps.sessions.session(sessionId);

    return session !== null && inTurn(session.state, backgroundCounts(session) !== null) ? t('harness.turnLock.note') : null;
  }

  /**
   * What applying `choice` to the session changes, checked against its harness's list and the permission modes it offers now: its model switch
   * and permission mode, each null where it stays, and whether it restarts the session, which one restart then carries whole. Null where nothing
   * differs from what runs; why not, as during a turn.
   */
  #planChoice(session: Session, choice: SessionChoice, consent: Restart): PlannedChoice | null | { error: string } {
    const turn = this.#turnRefusal(session.id);

    if (turn !== null) return { error: turn };

    const ended = session.state === 'ended';
    const { permissionMode, ...ask } = choice;
    let target: ModelSwitch = {};
    let restarts = false;

    if (Object.keys(ask).length > 0) {
      const view = this.#modelView(session);

      if (view === null) return { error: t('session.noModelSwitch.error') };

      const fields = view.switches;

      if (fields === null) return { error: view.readOnly! };

      const harness = this.deps.models?.(session.harness) ?? { label: session.harness, list: null };
      const checked = switchTarget(ask, view, fields, harness.list, harness.label);

      if ('error' in checked) return checked;
      // An older build's session records no effort: a model switch writes the one it runs at, which its record would otherwise lose.
      target = checked.model !== undefined && checked.effort === undefined && fields.effort && session.effort == null && view.effort !== null ? { ...checked, effort: view.effort } : checked;
    }

    let mode: string | null = null;

    if (permissionMode !== undefined) {
      const view = this.#permissionView(session);

      if (view === undefined || !view.choices.includes(permissionMode)) return { error: t('session.modeNotOffered.error') };

      if (view.current !== permissionMode || session.permissionMode !== permissionMode) {
        if (view.refusal !== null) return { error: view.refusal };
        mode = permissionMode;
        restarts ||= !ended && (view.restart || view.restarts?.includes(permissionMode) === true);
      }
    }

    if (Object.keys(target).length === 0 && mode === null) return null;
    if (restarts && this.deps.restart === undefined) return { error: t('session.cannotRestart.error') };

    return { switch: Object.keys(target).length === 0 ? null : target, mode, restarts, consent };
  }

  /**
   * Applies a planned choice before its message, checking `check` and the turn rule again at each step: one restart carrying it whole; or
   * for an ended session, a record its resume starts on; or in place, the permission mode then the model under the session's input lane, a
   * harness without an in-place switch carrying the model with the message's turn (`carry`). What a step applied stays applied where a later
   * one fails. The launch the session runs under after it, or why not.
   */
  async #applyChoice(sessionId: string, launch: string | null, planned: PlannedChoice, check: () => string | null): Promise<{ launch: string | null; carry: ModelSwitch | null } | { error: string }> {
    const recheck = (): string | null => check() ?? this.#turnRefusal(sessionId);
    const session = this.deps.sessions.session(sessionId);
    const refused = session === null ? t('conversation.timeline.ended.note') : (session.launchId ?? null) !== launch ? t('session.restartedWhileTyping.error') : recheck();

    if (refused !== null) return { error: refused };

    const models = (session!.state === 'ended' ? this.#adapters.get(session!.harness) : this.#adapter(session!))?.models;
    const carry = planned.switch !== null && models?.switch === undefined ? planned.switch : null;

    try {
      if (planned.restarts) {
        const failed = await this.deps.restart!(sessionId, launch, planned.switch, planned.mode, planned.consent, recheck);

        if (failed !== null) return failed;
        return { launch: this.deps.sessions.session(sessionId)?.launchId ?? null, carry: null };
      }

      if (session!.state === 'ended') {
        // A resume under way has read the record it starts on already.
        if (this.deps.resuming?.(sessionId) === true) return { error: t('session.resuming.error') };
        if (planned.mode !== null) this.deps.recordPermissionMode?.(sessionId, planned.mode);
        if (planned.switch !== null && carry === null) this.deps.record?.(sessionId, launch, planned.switch);
        return { launch, carry };
      }

      if (planned.mode !== null) {
        const failed = await this.#switchMode(sessionId, launch, planned.mode, recheck);

        if (failed !== null) return { error: failed };
      }

      if (planned.switch !== null && carry === null) {
        await models!.switch!(this.deps.sessions.session(sessionId)!, planned.switch, { check: recheck, reserve: () => this.deps.input.reserve(sessionId, launch, 'answer') });
      }

      return { launch, carry };
    } catch (error) {
      return { error: (error as Error).message };
    } finally {
      this.sessionsChanged();
    }
  }

  /** Switches the running session's permission mode in place under its input lane, as an answer holds it, and records it; why not, or null. */
  async #switchMode(sessionId: string, launch: string | null, mode: string, check: () => string | null): Promise<string | null> {
    const lane = await this.deps.input.reserve(sessionId, launch, 'answer');

    if ('refused' in lane) return lane.refused;

    const guarded = (): string | null => (lane.current() ? check() : t('harness.superseded.error'));

    try {
      const reason = guarded();

      if (reason !== null) return reason;

      const target = this.deps.sessions.session(sessionId)!;

      await this.#adapters.get(target.harness)!.permissionsConfig!.switch(target, mode, guarded);
      if (this.deps.sessions.session(sessionId)?.launchId !== launch) return t('session.switch.modelRelaunched.error');
      this.deps.recordPermissionMode?.(sessionId, mode);
      return null;
    } finally {
      lane.release();
    }
  }

  /**
   * Whether a session that is not current takes a reply whose view takes messages: a task session, which the reply makes the work item's
   * session, or a child session, which it reaches beside its parent.
   */
  repliable(sessionId: string): boolean {
    const session = this.deps.sessions.session(sessionId);

    return session !== null && (session.kind === 'task' || session.kind === 'child') && this.#view(session).conversation === 'full';
  }

  /** Why the session takes no message from the page now, as its composer shows it; null while it takes one. */
  refusesMessages(session: Session): string | null {
    // No page may have shown it since the server started.
    this.#checkGone(session);

    const view = this.#view(session);

    return view.conversation === 'full' ? null : (view.reason ?? t('harness.cannotResume.note'));
  }

  /** `answer` (`ANSWER`): answers a native request the page's current session waits on; 409 for one no longer pending, with the reason. */
  async answer(scope: SessionScope, { requestId, answer }: RequestAnswer): Promise<ReplyTo<typeof ANSWER>> {
    const { sessionId } = scope;
    const session = this.deps.sessions.session(sessionId);
    const adapter = session === null ? undefined : this.#adapter(session);
    if (session === null || session.state === 'ended' || adapter?.answer === undefined || !runsIn(this.deps.harnessView(session), 'structured')) return { status: 409, body: { error: t('session.noPendingRequest.error') } };
    // A page of an older build answers a permission prompt as a request; this build answers it only through its card.
    if (adapter.permissions?.open(session).some((one) => one.id === requestId) === true) return { status: 409, body: { error: t('session.reloadToAnswer.error') } };
    // The answer takes the session's lane, after a Stop or resume admitted before it, and under the launch the page answered.
    const reservation = await this.deps.input.reserve(sessionId, session.launchId ?? null, 'answer');
    if ('refused' in reservation) return { status: 409, body: { error: reservation.refused } };
    try {
      // The page may have moved to another work item while the answer waited for the lane.
      const moved = scope.recheck();
      if (moved !== null) return moved;
      // A Stop that took the lane meanwhile ends the session, so the answer is not dispatched.
      if (!reservation.current()) return { status: 409, body: { error: t('harness.superseded.error') } };
      await adapter.answer(session, requestId, answer);
      this.sessionsChanged();
      return { status: 200, body: { answered: true } };
    } catch (error) { return { status: 409, body: { error: String(error) } }; }
    finally { reservation.release(); }
  }

  /**
   * `interrupt` (`INTERRUPT`): ends the running turn of the page's session through its adapter, which holds the session's input like an answer;
   * why not, or null once the interrupt settled. The operator's messages still waiting at the press go back to the composer, so none starts
   * another turn; a Stop that failed leaves them waiting.
   */
  async interrupt(scope: SessionScope): Promise<string | null> {
    const { sessionId } = scope;
    const session = this.deps.sessions.session(sessionId);
    const adapter = session === null ? undefined : this.#adapter(session);

    if (session === null || adapter?.interrupt === undefined) return t('session.noTurnToInterrupt.error');
    if (session.state !== 'running' && session.state !== 'waiting') return t('session.noTurnRuns.error');

    if (this.#stopping.has(sessionId)) return t('session.stopOnItsWay.error');

    const launch = session.launchId ?? null;
    const returns = (id: string): boolean => {
      const message = this.deps.conversations.message(id);

      return message?.sessionId === sessionId && toComposer(message);
    };
    const unwritten = [...this.#starts.keys()].filter(returns);

    this.#stopping.add(sessionId);

    try {
      const why = await adapter.interrupt(session, { check: () => scope.recheck() === null ? this.#check(sessionId, launch) : t('session.pageMoved.error'), reserve: () => this.deps.input.reserve(sessionId, launch, 'answer'), returns });

      if (why === null) {
        for (const id of unwritten) {
          const waiting = this.#waiting.get(sessionId) ?? [];

          if (waiting.includes(id)) {
            this.#waiting.set(sessionId, waiting.filter((one) => one !== id));
            this.#delivered(id, { delivery: 'not-sent', error: t('session.stoppedUnsent.error') }, true);
          } else if (this.#starts.has(id)) {
            // Its harness has it and may still give it back unwritten.
            this.#stopped.add(id);
          }
        }
      }

      return why;
    } finally {
      this.#stopping.delete(sessionId);
      this.#pump(sessionId);
      this.sessionsChanged();
    }
  }

  /**
   * A message its harness counted as sent that its agent dropped before taking it (`ConversationPorts.undelivered`): it leaves the conversation
   * as a message not sent does, and goes back to the composers showing its session.
   */
  /**
   * A permission request of the session ended (design §3.3): notes the end once in its conversation, under a key of the session and request, so
   * the same end found again after a restart is not noted twice, and shows the session's view again.
   */
  permissionEnded(sessionId: string, request: PermissionRequest, end: PermissionEnd): void {
    const session = this.deps.sessions.session(sessionId);

    if (session === null || this.#closed) return;
    this.#noteLog(session).note(endNote(request, end), null, endNoteKey(sessionId, request.id));
    this.sessionsChanged();
  }

  /** What a harness saw of a message the server sent (`ConversationPorts.delivery`): settles its delivery and tells the windows once. */
  delivery(sessionId: string, ids: readonly string[], evidence: DeliveryEvidence): void {
    if (this.#closed) return;

    for (const message of settleDelivery(this.deps.conversations, sessionId, ids, evidence)) {
      this.#changed(sessionId, { type: 'message', message });
      this.#promptUnsent(message);
    }

    // A message a stopped server left open that this confirmed no longer holds the session's waiting messages back.
    if (this.#leftOpen.has(sessionId)) this.#pump(sessionId);
  }

  /** Tells the flow when a message carrying an approved prompt did not surely reach its session, so its work item says so and offers Approve again. */
  #promptUnsent(message: ConversationMessage, notSent?: string): void {
    const delivery: PromptUnsentDelivery | null = notSent !== undefined ? 'not-sent' : message.delivery === 'uncertain' || message.delivery === 'unconfirmed' ? message.delivery : null;

    if (delivery !== null && message.workItemId !== null && message.opId?.startsWith(APPROVED_PROMPT) === true) {
      this.deps.promptUnsent?.({ workItemId: message.workItemId, sessionId: message.sessionId, messageId: message.id, delivery, error: notSent ?? message.error ?? '' });
    }
  }

  undelivered(id: string, error: string): void {
    const message = this.deps.conversations.message(id);

    if (message === null || this.#closed) return;
    this.deps.conversations.updateMessage(id, { delivery: 'open' });
    this.#delivered(id, { delivery: 'not-sent', error }, true);
  }

  /** Sends a change to the windows showing its session, and to `also`, a window that must hear it wherever its scope moved, with `extra` fields. */
  #changed(sessionId: string, change: ConversationChange, also?: string, extra: { giveBack?: true } = {}): void {
    if (this.#closed) return;
    this.#chaptersChanged(sessionId, true);
    if (change.type === 'state') {
      // History pins the work item's state, so every page on the work item hears it, whichever of its sessions shows.
      this.#stateChanged(change.state.workItemId === null ? [] : this.deps.pageScopes.listing(change.state.workItemId));
      // The list row shows the work item's state, and the header the session's stage.
      this.deps.stateAdded?.();
      this.workItemChanged();
      return;
    }

    // Recorded before the results are checked, since a reply that only announces a file has no text to find.
    if (change.type === 'artifacts') this.#tagged(sessionId, change.replyId, change.artifacts);

    // A reply or a message's delivery may end a child's result.
    this.deps.results?.check();

    if (change.type === 'artifacts') return;

    const item = change.type === 'message' ? this.#messageView(change.message) : itemView({ type: 'reply', ...change.reply });
    const keys = new Set(this.deps.pageScopes.showing(sessionId));

    // Another session's messages and Volant Code's never name the work item.
    if (change.type === 'message' && change.message.delivery !== 'not-sent' && !change.message.withdrawn && change.message.workItemId !== null && !fromAnotherSession(change.message)) {
      this.deps.messageAdded?.(change.message.workItemId, sessionId, change.message.text);
    }

    if (also !== undefined) {
      keys.add(also);
    }

    for (const key of keys) {
      if (item.type === 'message') {
        this.deps.pageEvents.notify(key, MESSAGE, { message: item, ...extra });
      } else {
        this.deps.pageEvents.notify(key, REPLY, { reply: item });
      }
    }

    // A new message can push an unread reply past the retention limit, so every change counts again.
    this.#unreadChanged(sessionId);

    this.deps.questions.itemChanged(sessionId, change);
  }

  /**
   * Sends each window that lists the session's work item, while it is that work item's current session, its unread count when it changed.
   */
  #unreadChanged(sessionId: string): void {
    const count = this.#unread(sessionId);
    const session = this.deps.sessions.session(sessionId);

    if (session !== null && this.deps.sessions.sessionsFor(session.workItemId).at(-1)?.id === sessionId) {
      for (const key of this.deps.pageScopes.listing(session.workItemId)) {
        if (this.deps.pageEvents.changed(key, `unread ${session.workItemId}`, count)) {
          this.deps.pageEvents.notify(key, UNREAD, { workItemId: session.workItemId, count });
        }
      }
    }
  }

  /** The selected work item's entry: its current session's metadata and its earlier sessions; null with none or one that is gone. */
  entry(workItemId: number | null): WorkItemEntry | null {
    const item = workItemId === null ? null : this.deps.work.workItem(workItemId);
    const ticket = item === null ? null : this.deps.work.ticket(item.ticketId);

    if (item === null || ticket === null) {
      return null;
    }

    const all = this.deps.sessions.sessionsFor(item.id);
    const session = all.at(-1) ?? null;
    const standalone = isSession(item, ticket);
    const view = session === null ? null : this.#view(session, standalone);
    /** A session's latest stage, as its `stage` report or a reply set it. */
    const staged = (one: Session): { stage?: string } => {
      const stage = this.deps.conversations.latestState(one.id)?.headline;

      return stage === undefined ? {} : { stage };
    };
    // The earlier sessions newest first by their start, whichever of them was current before.
    const spans = currentSpans(all);
    const earlier = all
      .slice(0, -1)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((one) => {
        const parent = one.parentId == null ? undefined : all.find((other) => other.id === one.parentId);

        return { ...sessionEntry(one, this.#sessionName(one, standalone), this.deps.harnessView(one)), spans: spans.get(one.id) ?? [], ...staged(one), ...(parent === undefined ? {} : { parentName: this.#shownName(parent) }) };
      });

    return {
      workItemId: item.id,
      title: shownTitle(item, ticket),
      sessionId: session?.id ?? null,
      state: view?.state ?? null,
      conversation: view?.conversation ?? null,
      unread: session === null ? 0 : this.#unread(session.id),
      ...(view?.harness === undefined ? {} : { harness: view.harness }),
      ...(session === null ? {} : { sessionTitle: this.#sessionName(session, standalone), sessionSpans: spans.get(session.id) ?? [], ...staged(session) }),
      ...(earlier.length === 0 ? {} : { sessions: earlier }),
    };
  }

  /** The scope as the window is sent it, with its work item's entry. */
  scopeView(scope: PageScope | null): ScopeView | null {
    return scope === null ? null : { ...scope, workItem: this.entry(scope.workItemId) };
  }

  /** The session's terminal prompts, read through its adapter; none for a session not in terminal mode or whose adapter does not read the prompts it shows. */
  prompts(session: Session): TerminalPrompts | undefined {
    return runsIn(this.deps.harnessView(session), 'terminal') ? this.#adapter(session)?.prompts : undefined;
  }

  /** The conversation adapter of a registered harness; none for one not registered. */
  adapterOf(harness: string): ConversationAdapter | undefined {
    return this.#adapters.get(harness);
  }

  /**
   * An artifact's file, or a file an artifact uses, of the page's selected work item, by its name `@<id>/<rest>`, while the artifact is listed:
   * by real path under its file's folder (`artifactFile`), never in a `.git` folder or the Volant Code folder but for its artifacts; a file it uses at most
   * `LOCAL_RAW_MAX_BYTES`. It is opened here and checked to
   * be the file found, so a file swapped for a link after the check is not served; the caller streams from `fd` and the stream closes it.
   */
  artifactFile(scope: WorkItemScope, name: string): ArtifactFile | null {
    const named = ARTIFACT_NAME.exec(name);
    const entry = named === null ? null : (this.#artifacts.get(scope.workItemId)?.entry(Number(named[1])) ?? null);
    const real = entry === null ? null : artifactFile(entry, named![2]!);

    if (real === null || 'why' in taggedFile(real, null, this.deps.volantFolder)) {
      return null;
    }

    const opened = openFileSync(real);

    // The announced file streams at any size, as a migrated video; a file beside it, at most `LOCAL_RAW_MAX_BYTES`.
    if (opened !== null && real !== entry!.path && opened.info.size > BigInt(LOCAL_RAW_MAX_BYTES)) {
      closeSync(opened.fd);
      return null;
    }

    return opened === null ? null : { path: real, ...artifactMime(real), fd: opened.fd, size: Number(opened.info.size) };
  }

  /** The name of the page's work item's artifact whose file is `real`, a real path; null for any other file. */
  pageArtifactAt(scope: WorkItemScope, real: string): string | null {
    const entry = this.deps.conversations.artifacts(scope.workItemId).find((one) => one.path === real);

    return entry === undefined ? null : artifactName(entry);
  }

  /** Tells the pages that follow the work item's artifacts that its store's entries changed. */
  #entriesChanged(workItemId: number): void {
    this.#artifacts.get(workItemId)?.set(this.deps.conversations.artifacts(workItemId));
  }

  /**
   * Announces the files a reply's artifact tags name as artifacts of its session's work item, at the reply's time, so a reply read again moves
   * nothing: by real path, a relative path against the session's folder, only an existing file outside any `.git` folder and the Volant Code
   * folder, or in its artifact folder. A tag that names anything else is logged, and noted once in the conversation.
   */
  #tagged(sessionId: string, replyId: string, tags: ArtifactTag[]): void {
    const session = this.deps.sessions.session(sessionId);

    if (session?.workItemId == null) {
      return;
    }

    const workItemId = session.workItemId;
    const at = this.deps.conversations.reply(replyId)?.at ?? this.deps.now();
    let changed = false;

    for (const tag of tags) {
      const named = taggedFile(tag.path, session.cwd || null, this.deps.volantFolder);
      // The artifact route serves a file only by a name of `ARTIFACT_SEGMENT`s, so a dotfile is no artifact.
      const found = 'why' in named || ARTIFACT_SEGMENT.test(basename(named.real)) ? named : { why: t('session.artifact.badName.error') };

      if ('why' in found) {
        this.deps.log(`session ${sessionId}: artifact tag ${JSON.stringify(tag.path)} ignored: ${found.why}`, 'debug');

        // A reply read again after its file was deleted: the reply, or a later one, announced it.
        const target = localTarget(tag.path, session.cwd || null);
        const path = target === null ? null : join(realPathSync(dirname(target)) ?? dirname(target), basename(target));

        if (!this.deps.conversations.artifacts(workItemId).some((entry) => entry.path === path && entry.announcedAt >= at)) {
          this.#noteLog(session).note(t('session.artifact.notShown.error', { file: tag.path, why: found.why }), null, `artifact:${replyId}:${tag.path}`);
        }

        continue;
      }

      const real = found.real;

      if (session.cwd) {
        this.deps.artifactTagged?.(session.cwd, real);
      }

      if (session.kind === 'child') {
        this.deps.results?.announced(sessionId, real);
      }

      if (this.deps.conversations.announceArtifact(workItemId, real, tag.title, tag.kind, at)) {
        this.deps.log(`work item ${workItemId}: artifact announced: ${real}`);
        changed = true;
      }
    }

    if (changed) {
      this.#entriesChanged(workItemId);
    }
  }

  /** Adds a note Volant Code writes to the session's conversation, such as a session command it ran; nothing for an unknown session. */
  sessionNote(sessionId: string, text: string): void {
    const session = this.deps.sessions.session(sessionId);

    if (session !== null) {
      this.#noteLog(session).note(text);
    }
  }

  /**
   * The name of the work item's artifact whose file is at `path`, as an approval's draft: the file, a relative path against `cwd`, is announced
   * now, keeping the title and kind an earlier announcement gave it; or why it is none.
   */
  artifactNamed(workItemId: number, cwd: string | null, path: string): { name: string } | { why: string } {
    const found = taggedFile(path, cwd || null, this.deps.volantFolder);

    if ('why' in found) {
      return found;
    }

    // The artifact route serves an artifact's file only by a name of `ARTIFACT_SEGMENT`s, so a dotfile is none.
    if (!ARTIFACT_SEGMENT.test(basename(found.real))) {
      return { why: t('session.artifact.badName.error') };
    }

    const kept = () => this.deps.conversations.artifacts(workItemId).find((entry) => entry.path === found.real);
    const before = kept();

    if (this.deps.conversations.announceArtifact(workItemId, found.real, before?.title ?? null, before?.kind ?? null, this.deps.now())) {
      this.deps.log(`work item ${workItemId}: artifact announced: ${found.real}`);

      if (cwd && before === undefined) {
        this.deps.artifactTagged?.(cwd, found.real);
      }

      this.#entriesChanged(workItemId);
    }

    const entry = kept();

    return entry === undefined ? { why: t('session.artifact.itemGone.error') } : { name: artifactName(entry) };
  }

  /** Sends each page its selected work item's entry when it changes without changing the selection. */
  workItemChanged(): void {
    for (const key of this.deps.pageEvents.keys()) {
      const scope = this.deps.pageScopes.scope(key);

      if (scope === null) {
        continue;
      }

      const workItem = this.entry(scope.workItemId);

      if (this.deps.pageEvents.changed(key, 'workItem', workItem)) {
        this.deps.pageEvents.notify(key, WORK_ITEM, { workItem });
      }
    }

    this.deps.listChanged?.();
  }

  /**
   * A stream of the key opened with its `hello`: messages a stopped server left that were settled not sent go back to its composer, and those it
   * left being typed are settled, once a window showing their session opens.
   */
  #opened(key: string, send: Send): void {
    const showing = this.deps.pageScopes.scope(key)?.sessionId ?? null;
    const left = showing === null ? undefined : this.#leftOpen.get(showing);
    const owed = showing === null ? undefined : this.#toGiveBack.get(showing);
    const choices = showing === null ? undefined : this.#choicesLeft.get(showing);
    const refused = showing === null ? undefined : this.#refusedLeft.get(showing);

    if (showing !== null && refused !== undefined) {
      this.#refusedLeft.delete(showing);
      for (const { id, error } of refused) this.#delivered(id, { delivery: 'not-sent', error }, true);
    }

    if (showing !== null && choices !== undefined) {
      this.#choicesLeft.delete(showing);

      // Settled with the window's composer to take the text back, before the session's later messages go.
      for (const message of choices) {
        if (this.deps.conversations.message(message.id)?.delivery === 'open') this.#delivered(message.id, { delivery: 'not-sent', error: t('session.restartedChoice.error') }, true);
      }

      this.#pump(showing);
    }

    if (showing !== null && owed !== undefined) {
      this.#toGiveBack.delete(showing);

      for (const message of owed) {
        send(MESSAGE, { message: itemView({ type: 'message', ...message }), giveBack: true });
      }
    }

    if (showing !== null && left !== undefined) {
      this.#leftOpen.delete(showing);

      // Only a harness that types messages as one joins them, into a session in terminal mode; another sends each alone, whatever its paste time.
      const session = this.deps.sessions.session(showing);
      const joins = session !== null && this.#adapter(session)?.joinMessages !== undefined && runsIn(this.deps.harnessView(session), 'terminal');

      // Each as it is now: one the transcript confirmed meanwhile is settled no more.
      const current = left.map((one) => this.deps.conversations.message(one.id)).filter((one): one is ConversationMessage => one !== null && (one.delivery === 'open' || one.delivery === 'uncertain'));

      for (const messages of joins ? pastedTogether(current) : current.map((message) => [message])) {
        this.#settleLeftOpen(messages);
      }

      this.#pump(showing);
    }
  }

  /** The ended sessions whose harness no longer has their conversation, each as last checked while a page showed it (`#checkGone`). */
  readonly #gone = new Set<string>();

  /** Whether the harness of the session no longer has its conversation. It reads no file, so the list may ask. */
  gone(sessionId: string): boolean {
    return this.#gone.has(sessionId);
  }

  /**
   * Checks whether the harness still has the conversation of a session a page shows. When that changed, the session's questions and unread count
   * change with it, and the pages that show it start again from a new `hello`, but `opening`, which gets one now.
   */
  #checkGone(session: Session, opening?: string): void {
    // A session that never got an entry of a record, as one that failed to start, has none to lose.
    const gone = session.state === 'ended' && this.#adapters.get(session.harness)?.gone(session) === true && [...this.deps.conversations.nativeIds(session.id).values()].some((ids) => ids.length > 0);

    if (gone === this.#gone.has(session.id)) return;
    if (gone) this.#gone.add(session.id);
    else this.#gone.delete(session.id);

    this.deps.log(`session ${session.id}: its harness ${gone ? 'no longer has its conversation, so only what Volant Code stores itself shows' : 'has its conversation again'}`);
    this.deps.questions.changedNow(session.id);
    this.#unreadChanged(session.id);

    for (const key of this.#openPages(session.id)) {
      if (key !== opening) this.deps.pageEvents.notify(key, HELLO, this.deps.pageEvents.hello(key));
    }
  }

  /** How many replies of the session are unread; none that no page can show. */
  #unread(sessionId: string): number {
    return this.gone(sessionId) ? 0 : this.deps.conversations.unreadCount(sessionId);
  }

  /** Reads the rest of the transcript of the ended session the key's page shows, which can add replies, questions and list changes. */
  #readShown(key: string): void {
    const sessionId = this.deps.pageScopes.scope(key)?.sessionId ?? null;
    const session = sessionId === null ? null : this.deps.sessions.session(sessionId);

    if (session !== null) {
      this.#adapter(session)?.readEnded(session);
      this.#checkGone(session, key);
    }
  }

  /** The service's part of a window's `hello`: its scope, its work item's sessions, and its current session's newest items. */
  #hello(key: string): Partial<Hello> {
    const scope = this.deps.pageScopes.scope(key);
    if (scope === null) {
      this.deps.pageEvents.forget(key, 'state');
      this.deps.pageEvents.forget(key, 'workItem');
      return { scope: null, sessions: [], items: [], more: false, state: null, unread: 0, artifacts: [] };
    }

    const current = scope.sessionId === null ? null : this.deps.sessions.session(scope.sessionId);
    const page = scope.sessionId === null ? { items: [], more: false } : this.#storedPage(scope.sessionId, null, PAGE_ITEMS);
    const state = this.state(scope);

    this.deps.pageEvents.remember(key, 'state', state);

    const unread = scope.sessionId === null ? 0 : this.#unread(scope.sessionId);
    const view = this.scopeView(scope)!;

    this.deps.pageEvents.remember(key, 'workItem', view.workItem);

    if (view.workItem !== null) {
      this.deps.pageEvents.remember(key, `unread ${view.workItem.workItemId}`, view.workItem.unread);
    }

    const artifacts = this.#artifactsOf(scope, key);
    const session = current === null ? null : this.#shownView(scope, current);

    const items = page.items.filter((item) => !item.withdrawn);

    return {
      scope: view,
      sessions: session === null ? [] : [session],
      items: items.map((item) => (item.type === 'message' ? this.#messageView(item) : itemView(item))),
      more: page.more,
      chapters: scope.sessionId === null ? [] : this.#pageChapters(scope.sessionId, items, key),
      state,
      unread,
      artifacts: this.deps.pageScopes.isPage(key) ? (artifacts?.list() ?? []) : [],
    };
  }

  /** The artifacts of a window's work item, followed while a page that shows the work item has a stream, `key` included, which may be opening. */
  #artifactsOf(scope: PageScope, key?: string): AnnouncedArtifacts | null {
    this.#followArtifacts(key);

    return scope.workItemId === null ? null : (this.#artifacts.get(scope.workItemId) ?? null);
  }

  /** Follows the artifacts of each work item a page with a stream shows, and stops following the others. */
  #followArtifacts(opening?: string): void {
    const paged = new Set<number>();

    for (const key of new Set([...this.deps.pageEvents.keys(), ...(opening === undefined ? [] : [opening])])) {
      const scope = this.deps.pageScopes.scope(key);

      if (scope?.workItemId != null && this.deps.pageScopes.isPage(key)) {
        paged.add(scope.workItemId);
      }
    }

    for (const [workItemId, artifacts] of this.#artifacts) {
      if (!paged.has(workItemId)) {
        artifacts.close();
        this.#artifacts.delete(workItemId);
      }
    }

    for (const workItemId of paged) {
      if (!this.#artifacts.has(workItemId)) {
        const artifacts: AnnouncedArtifacts = new AnnouncedArtifacts(this.deps.conversations.artifacts(workItemId), {
          onChange: (change) => {
            if (this.#artifacts.get(workItemId) === artifacts) {
              this.#artifactChanged(workItemId, change);
            }
          },
          now: this.deps.now,
          log: (line, level) => this.deps.log(`work item ${workItemId}: ${line}`, level),
        });

        this.#artifacts.set(workItemId, artifacts);
      }
    }
  }

  /** Sends an artifact's change to the pages that show its work item. */
  #artifactChanged(workItemId: number, change: { artifact: Artifact } | { path: string; removed: true }): void {
    for (const key of this.deps.pageEvents.keys()) {
      if (this.deps.pageScopes.isPage(key) && this.deps.pageScopes.scope(key)?.workItemId === workItemId) {
        this.deps.pageEvents.notify(key, ARTIFACT, artifactChange(change));
      }
    }
  }

  /**
   * The state of a window's scope: its work item's latest from a session that is not a child, or the migration, whichever session the scope
   * shows; else null. A child's state is the child's own and never stands for the work item.
   */
  state(scope: PageScope): StateView | null {
    const latest = scope.workItemId === null ? null : this.deps.conversations.workItemState(scope.workItemId);

    const session = latest === null || latest.sessionId === null ? null : this.deps.sessions.session(latest.sessionId);
    const newest = session === null ? null : (this.deps.sessions.sessionsFor(session.workItemId).at(-1)?.id ?? null);

    return latest === null ? null : stateView(latest, session, newest, session === null ? null : this.deps.harnessView(session));
  }

  /** Sends each of the windows its state again when it changed: a new or updated state, or a newer session of its work item. */
  #stateChanged(keys: Iterable<string>): void {
    for (const key of keys) {
      const scope = this.deps.pageScopes.scope(key);

      if (scope === null || !this.deps.pageEvents.isOpen(key)) {
        continue;
      }

      const state = this.state(scope);

      if (this.deps.pageEvents.changed(key, 'state', state)) {
        this.deps.pageEvents.notify(key, STATE, { state });
      }
    }
  }

  /** A page's key closed with its stream: a conversation stream still open under it no longer counts for watching artifacts. */
  windowClosed(): void {
    this.#followArtifacts();
  }

  /** The work items whose artifacts are followed, for tests. */
  watching(): number[] {
    return [...this.#artifacts.keys()];
  }

  /** Tells each window whose work item or current session changed, which then starts from empty with a fresh `hello`. */
  scopesChanged(keys: string[]): void {
    for (const key of keys) {
      this.deps.pageEvents.notify(key, SCOPE, { scope: this.scopeView(this.deps.pageScopes.scope(key)) });
      this.deps.pageEvents.notify(key, HELLO, this.deps.pageEvents.hello(key));
      // A page's stream opens before it selects its work item, as after every reload: what a stopped server left for the session it now shows is
      // settled now.
      if (this.deps.pageEvents.isOpen(key)) this.#opened(key, (event, payload) => this.deps.pageEvents.notify(key, event, payload as never));
    }

    if (keys.length > 0) {
      this.#followArtifacts();
    }
  }

  /** Why recent messages were not sent, by session and `opId`, so a repeated `send` gets the refusal rather than type it again. */
  readonly #unsent = new Map<string, string>();
  /** The window each open typed message came from, which hears that it was not sent even after its scope moved to another session. */
  readonly #senders = new Map<string, string>();

  /** Sends each window its current session again when its state changed, which the header's icon shows; `calls` names one whose tool calls
   *  changed. */
  sessionsChanged(calls?: string): void {
    this.deps.results?.check();
    this.#sendSessions();
    // A session's state ends its turn, and a stage report heads a chapter.
    for (const key of this.deps.pageEvents.keys()) {
      const id = this.deps.pageScopes.scope(key)?.sessionId;

      if (id != null) this.#chaptersChanged(id, id === calls);
    }
    // The next page to show a session whose turn ended counts that turn for good, so the calls last read are not kept for it.
    for (const id of this.#liveCalls.keys()) if (!this.#inTurn(id) && this.#openPages(id).length === 0) this.#liveCalls.delete(id);
    // A permission request that ended, or a view that changed, may let held messages go.
    this.#pumpAll();

    // A state reported with `report stage`, or a newer session, which makes the state shown old.
    this.#stateChanged(this.deps.pageEvents.keys());
    this.workItemChanged();
  }

  /**
   * The session a window shows, as it is sent. An earlier session the page chose says what a reply in it does (`earlier`): it takes the reply
   * as the current session would, unless it is a setup session or takes no message, which it shows read-only with no request to answer.
   */
  #shownView(scope: PageScope, session: Session): SessionView {
    const view = this.#view(session);

    if (scope.earlier !== true) {
      const waitingSessions = this.#waitingSessions(session);

      return waitingSessions.length === 0 ? view : { ...view, waitingSessions };
    }

    if (session.kind === 'setup' || view.conversation !== 'full') {
      const reason = session.kind === 'setup' ? t('session.setupNoReply.error') : view.reason;

      return { ...view, conversation: view.conversation === 'none' ? 'none' : 'read-only', reason, interactions: [], permissions: [], serverRequests: [], newWorkRequests: [], earlier: 'read-only' };
    }

    // A child takes replies, answers its cards and switches its model as the current session does, and stays a child.
    if (session.kind === 'child') {
      return { ...view, earlier: 'child' };
    }

    const current = this.deps.sessions.sessionsFor(session.workItemId).at(-1);
    const earlier = TURN_IN_PROGRESS.includes(session.state) ? 'running' : current !== undefined && current.id !== session.id && TURN_IN_PROGRESS.includes(current.state) && current.cwd === session.cwd ? 'beside' : 'resumes';

    // An earlier session's permission prompts are answered once it is the work item's session again, or in its console.
    return { ...view, permissions: [], serverRequests: [], newWorkRequests: [], earlier };
  }

  /**
   * The other sessions of the current session's work item that wait on the operator, with a child's prompts, which are the operator's to answer,
   * never its parent's, and are not denied for being a child's (operator decision 2026-12-26). An earlier task session's are answered in it.
   */
  #waitingSessions(current: Session): WaitingSession[] {
    const item = this.deps.work.workItem(current.workItemId);

    if (item?.status === 'done') return [];

    const standalone = this.#standalone(item);

    return this.deps.sessions
      .sessionsFor(current.workItemId)
      .filter((one) => one.id !== current.id && one.state !== 'ended')
      .flatMap((one) => {
        const { permissions, requests: native } = one.kind === 'child' ? this.#prompts(one) : { permissions: [], requests: null };
        const requests = native ?? [];

        // A prompt may come before the stored state says the session waits.
        return one.state !== 'waiting' && permissions.length + requests.length === 0 ? [] : [{ id: one.id, name: this.#sessionName(one, standalone), launch: one.launchId ?? null, permissions, requests }];
      });
  }

  /** Sends each window its current session when its view differs from the one it was last sent. */
  #sendSessions(): void {
    for (const key of this.deps.pageEvents.keys()) {
      const scope = this.deps.pageScopes.scope(key);
      const session = scope?.sessionId == null ? null : this.deps.sessions.session(scope.sessionId);

      if (session === null) {
        continue;
      }

      // A harness that asks its program for the session's record may have heard the answer.
      this.#checkGone(session);

      const view = this.#shownView(scope!, session);

      if (this.deps.pageEvents.changed(key, 'session', view)) {
        this.deps.pageEvents.notify(key, SESSION, { session: view });
      }
    }
  }

  /**
   * `send` (`SEND`): a message typed in the window's composer to its current session, which the router checked.
   * Refused with 409 for a session that cannot take it or one resumed under another launch; the declaration refuses an empty or long text. The message is stored `open` and answered at once; its typing runs in the session's queue, and its delivery arrives as `message`
   * events. A repeated `opId` returns the message it added and types nothing again. `command` types a slash command chosen from the composer's
   * list without the escape that keeps every other message a message; it must be one line that starts with `/name`. `choice`, the chip's change
   * of the session's own settings, is checked now and applied before the message is typed (`#applyChoice`); a change that fails gives the
   * message back unsent.
   */
  send(scope: SessionScope, input: SendInput): ReplyTo<typeof SEND> {
    const { opId, launch, command, dictated } = input;
    const { key: pageKey, sessionId } = scope;
    const given = 'answers' in input ? input.answers : null;
    // A card's Send posts its answers, whose text the server writes (`answerMessage`).
    const text = 'text' in input ? input.text : '';

    const unsent = this.#unsent.get(`${sessionId} ${opId}`);

    if (unsent !== undefined) {
      return { status: 409, body: { error: unsent } };
    }

    const earlier = this.deps.conversations.messageByOpId(sessionId, opId);

    if (earlier !== null) {
      return { status: 200, body: { message: itemView({ type: 'message', ...earlier }) } };
    }

    if (command === true && !SLASH_COMMAND.test(text.trim())) {
      return { status: 400, body: { error: t('session.commandShape.error') } };
    }

    // The router found the session in the store.
    const session = this.deps.sessions.session(sessionId)!;
    const refusesMessages = this.refusesMessages(session);

    if (refusesMessages !== null) {
      return { status: 409, body: { error: refusesMessages } };
    }

    if ((session.launchId ?? null) !== launch) {
      return { status: 409, body: { error: t('session.restartedWhileTyping.error') } };
    }

    // A resume follows an ended app-server thread again, which clears an error left from before it ended.
    const cannotType = session.state === 'ended' ? null : (this.#adapter(session)?.cannotSend(session) ?? null);

    if (cannotType !== null) {
      return { status: 409, body: { error: cannotType } };
    }

    // An earlier session's chip takes no choice, but a child's does: it is reached beside its parent.
    const planned = input.choice === undefined ? null : scope.earlier === true && session.kind !== 'child' ? { error: t('session.earlier.note') } : this.#planChoice(session, input.choice, { endsBackgroundWork: input.endsBackgroundWork === true });

    if (planned !== null && 'error' in planned) {
      return { status: 409, body: { error: planned.error } };
    }

    const written = given === null ? null : this.deps.questions.answerText(session.id, given);

    if (written !== null && 'refused' in written) {
      return { status: 409, body: { error: written.refused } };
    }

    // A reply in an earlier session first makes it the work item's session, so the message goes to the current session, resuming it if it ended.
    const picked = scope.earlier !== true ? null : this.deps.pick === undefined ? t('session.earlier.note') : this.deps.pick(session.workItemId, session.id);

    if (picked !== null) {
      return { status: 409, body: { error: picked } };
    }

    if (written !== null) {
      const message = this.#type(session, pageKey, launch, written.text, { opId, command: false, answers: written.answers });

      this.deps.questions.told(session.id, written.dismissals, message.id);

      return { status: 200, body: { message: itemView({ type: 'message', ...message }) } };
    }

    // A draft the page dictated into goes as a [voice] message; a command never.
    const message = this.#type(session, pageKey, launch, text, { opId, command: command === true, dictated: command !== true && dictated === true, ...(planned === null ? {} : { choice: planned }) });

    return { status: 200, body: { message: itemView({ type: 'message', ...message }) } };
  }

  /**
   * Types the server's continue text into a session waiting on its usage limit, as a typed message no window sent:
   * through the same guarded input, so it waits for an empty input box and is never typed twice. Why not, for a session that cannot take it.
   */
  continueAfterLimit(sessionId: string, text: string, guard: () => string | null = () => null): string | null {
    const session = this.deps.sessions.session(sessionId);

    // The continue text never resumes an ended session, as a message does.
    if (session === null || session.state === 'ended') {
      return t('conversation.timeline.ended.note');
    }

    const refusesMessages = this.refusesMessages(session);

    if (refusesMessages !== null) {
      return refusesMessages;
    }

    const cannotType = this.#adapter(session)?.cannotSend(session) ?? null;

    if (cannotType !== null) {
      return cannotType;
    }

    // `guard` is checked again just before the typing, as the session's queue may hold it until the limit no longer applies.
    this.#type(session, null, session.launchId ?? null, text, { opId: `${LIMIT_OP}${this.deps.newId()}`, command: false, guard });

    return null;
  }

  /**
   * Types a stored message carrying Approve's prompt, as a reply typed in the composer is: it starts a turn, joins or queues behind the running
   * one, and resumes a session the idle release ended; a one-line `/name` text goes as a slash command, as one chosen from the composer's list
   * does, so a skill's prompt runs it. One the session takes no longer is not sent, which the flow hears (`promptUnsent`).
   */
  dispatch(messageId: string): void {
    const message = this.deps.conversations.message(messageId);

    if (message === null || message.delivery !== 'open' || this.#closed) {
      return;
    }

    const session = this.deps.sessions.session(message.sessionId);
    const refused = session === null ? t('conversation.timeline.ended.note') : this.refusesTyped(session);

    if (refused !== null) {
      this.#delivered(messageId, { delivery: 'not-sent', error: refused });
      return;
    }

    this.#dispatch(session!, message, { command: SLASH_COMMAND.test(message.text) });
  }

  /** Why the session takes no message the server types now: its view's reason, or its adapter's while it has not ended, as `send` checks. */
  refusesTyped(session: Session): string | null {
    return this.refusesMessages(session) ?? (session.state === 'ended' ? this.restarting(session) : (this.#adapter(session)?.cannotSend(session) ?? null));
  }

  /** Why the session's harness takes no message, nor resumes the session, until its program is replaced; null while it does. */
  restarting(session: Session): string | null {
    return this.#adapters.get(session.harness)?.restarting?.() ?? null;
  }

  /**
   * A message from session `from` to session `to`, whose text starts with the line naming its sender (`[from …]`), so the agent does not take it for
   * the operator's. It takes the operator's path: it starts a turn, joins or queues behind the running one, resumes a session the idle release
   * ended, and waits behind an open permission prompt. `queued` when it does not start a turn now.
   */
  sessionMessage(from: string | MessageSender, to: string, text: string): { queued: boolean; id: string } | { refused: string } {
    const session = this.deps.sessions.session(to);

    if (session === null) {
      return { refused: t('session.unknown.error', { id: String(to) }) };
    }

    const refused = this.refusesTyped(session);

    if (refused !== null) {
      return { refused };
    }

    const message = this.#type(session, null, session.launchId ?? null, text, { opId: `session-${this.deps.newId()}`, command: false, ...(typeof from === 'string' ? { from } : { sender: from }) });

    return { queued: inTurn(session.state, backgroundCounts(session) !== null) || this.#holds.has(message.id), id: message.id };
  }

  /**
   * Stores a message `open` and queues its typing in the session's input, with `[voice]` before a dictated one. `from` names the session that sent
   * it, or `sender` a paired environment's session or Volant Code; such messages are typed together only with each other, and which a harness that would queue it behind a running turn holds until the
   * turn ends.
   */
  #type(
    session: Session,
    pageKey: string | null,
    launch: string | null,
    text: string,
    options: { opId: string; command: boolean; dictated?: boolean; guard?: () => string | null; answers?: MessageAnswer[]; from?: string; sender?: MessageSender; choice?: PlannedChoice },
  ): ConversationMessage {
    const sessionId = session.id;
    const dictated = options.dictated === true;
    // What it answers, resolved once now against the questions open (design § 4); a command or the server's own message none.
    const answers = options.answers ?? (options.command || pageKey === null ? [] : this.deps.questions.resolveTyped(sessionId, text, dictated ? 'voice' : 'typed'));
    const added: Omit<ConversationMessage, 'ord'> = {
      id: `m-${this.deps.newId()}`,
      sessionId,
      workItemId: session.workItemId,
      at: this.deps.now(),
      origin: dictated ? 'voice' : 'typed',
      text,
      // Not in the transcript until Claude receives it, so it waits after the items that are (`inTranscript`).
      transcriptUuid: null,
      provisional: true,
      withdrawn: false,
      delivery: 'open',
      error: null,
      opId: options.opId,
      pastedAt: null,
      launch,
      answers,
      queued: queueEntry(options),
      ...(options.from === undefined ? {} : { fromSession: options.from }),
      ...(options.sender === undefined ? {} : { sender: options.sender }),
    };

    this.deps.conversations.addMessage(added);
    if (pageKey !== null) {
      this.#senders.set(added.id, pageKey);
    }

    return this.#dispatch(session, this.deps.conversations.message(added.id)!, options);
  }

  /** Queues the typing of a stored `open` message in its session's input (`#type`). */
  #dispatch(session: Session, message: ConversationMessage, options: { command: boolean; guard?: () => string | null; choice?: PlannedChoice; restored?: true }): ConversationMessage {
    const sessionId = session.id;

    this.#entries.set(message.id, queueEntry(options));
    const launch = message.launch ?? null;
    const another = fromAnotherSession(message);
    const typed = typedText(message);

    this.#changed(sessionId, { type: 'message', message });
    // A message that carries a choice goes alone, and only while no turn runs that its change would reach: one applied in place, or carried with
    // the message (`carry`); a session that restarted or resumes for it is starting, which its harness waits out.
    const deliver = (to: Session, toLaunch: string | null, carry: ModelSwitch | null = null, inPlace = false): void => this.#adapter(to)?.send(to, message, typed, (outcome) => this.#delivered(message.id, outcome), {
      check: () => this.#check(sessionId, toLaunch) ?? options.guard?.() ?? (carry === null && !inPlace ? null : this.#turnRefusal(sessionId)),
      reserve: () => this.deps.input.reserve(sessionId, toLaunch, 'send'),
      pasting: (at) => this.deps.conversations.updateMessage(message.id, { pastedAt: at }),
      command: options.command,
      steps: (steps) => this.#steps.set(message.id, steps),
      blocked: () => (this.#stopped.has(message.id) ? { on: 'queue' } : this.#blocked(sessionId)),
      // Messages for the same launch may be typed as one, the operator's apart from other sessions'; the usage limit's continue text has a guard
      // of its own, so it goes alone.
      ...(options.guard === undefined && options.choice === undefined ? { combine: `${another ? 'session ' : ''}${toLaunch ?? ''}` } : {}),
      ...(another ? { fromSession: true as const } : {}),
      ...(carry === null ? {} : { switch: carry }),
    });

    // The send runs until its outcome, so a server restart waits for it; one the paused server refuses is not sent. A message that waits in the
    // session's queue is not in it: it starts once nothing holds it back. One a stopped server left waiting goes again as one its harness held.
    let started = options.restored === true;
    // Where the choice left the message: the launch it goes to, the switch its turn carries and whether the choice applied in place, which a
    // message its harness held keeps until its turn takes it.
    let chosen: { at: string | null; carry: ModelSwitch | null; inPlace: boolean } | null = null;
    const start = (): void => {
    const again = started;

    started = true;
    const sending = this.deps.activity.run(
      'a message is being sent',
      () =>
        new Promise<void>((done) => {
          this.#sending.set(message.id, done);
          // From here its choice, a resume or its harness may act on it, so a restart no longer puts it back in the queue.
          this.deps.conversations.updateMessage(message.id, { queued: null });

          const go = (current: Session, at: string | null = launch, carry: ModelSwitch | null = null, inPlace = false): void => {
            chosen = { at, carry, inPlace };

            if (current.state !== 'ended') {
              deliver(current, at, carry, inPlace);
            } else {
              // An ended session resumes under a new launch, which the message is then sent to; its harness waits until the resumed session
              // can take it. The message names that launch, so a server that restarts while it is typed settles it in that launch.
              void (this.deps.resume?.(sessionId) ?? Promise.resolve(t('harness.cannotResume.note'))).then((refused) => {
                const resumed = this.deps.sessions.session(sessionId);

                if (refused !== null || resumed === null || resumed.state === 'ended') {
                  this.#delivered(message.id, { delivery: 'not-sent', error: refused ?? t('harness.cannotResume.note') });
                  return;
                }

                this.deps.conversations.updateMessage(message.id, { launch: resumed.launchId ?? null });
                chosen = { at: resumed.launchId ?? null, carry, inPlace: false };
                deliver(resumed, resumed.launchId ?? null, carry);
              }, (error: unknown) => this.#delivered(message.id, { delivery: 'not-sent', error: String(error) }));
            }
          };
          // The choice applies first, then the message goes to the session as the choice left it: on a new launch after a restart, resuming an
          // ended session on its record. A choice that fails gives the message back unsent.
          const choose = (current: Session): void => {
            if (options.choice === undefined) {
              // A message from another session or from Volant Code goes to the session as it stands when it starts, on the launch a choice
              // before it restarted it onto; the operator's goes to the launch the page sent it to.
              const now = current.launchId ?? null;

              if (another && current.state !== 'ended' && now !== launch) {
                this.deps.conversations.updateMessage(message.id, { launch: now });
                go(current, now);
                return;
              }

              go(current);
              return;
            }

            // An ended session takes its choice as a record for the resume this message starts.
            const allowed = (): string | null => {
              const now = this.deps.sessions.session(sessionId);

              return now?.state === 'ended' && (now.launchId ?? null) === launch ? null : this.#check(sessionId, launch);
            };

            void this.#applyChoice(sessionId, launch, options.choice, allowed).then((applied) => {
              const now = this.deps.sessions.session(sessionId);

              if ('error' in applied || now === null) {
                this.#delivered(message.id, { delivery: 'not-sent', error: 'error' in applied ? applied.error : t('conversation.timeline.ended.note') });
                return;
              }

              if (applied.launch !== launch) this.deps.conversations.updateMessage(message.id, { launch: applied.launch });
              go(now, applied.launch, applied.carry, !options.choice!.restarts && current.state !== 'ended');
            }, (error: unknown) => this.#delivered(message.id, { delivery: 'not-sent', error: String(error) }));
          };

          // A stop or release in the session's lane, as of a replaced session a reply picked, may end it: the message waits for it, then goes
          // to the session as it stands, resuming it if it ended.
          const ending = this.deps.ending?.(sessionId) ?? null;

          if (again) {
            // A held message goes again to the launch it was given to, never resuming a session that ended meanwhile, with the switch its turn
            // carries; one from another session or from Volant Code follows a choice that restarted the session meanwhile onto its new launch.
            const current = this.deps.sessions.session(sessionId) ?? session;
            const given = this.deps.conversations.message(message.id)?.launch ?? launch;
            const now = current.launchId ?? null;

            if (another && options.choice === undefined && current.state !== 'ended' && now !== given) {
              this.deps.conversations.updateMessage(message.id, { launch: now });
              deliver(current, now);
            } else {
              deliver(current, given, chosen?.carry ?? null, chosen?.inPlace ?? false);
            }
          } else if (ending === null) {
            // As the session stands when the message starts, which a message with a choice before it may have changed.
            choose(this.deps.sessions.session(sessionId) ?? session);
          } else {
            void ending.then(() => choose(this.deps.sessions.session(sessionId) ?? session));
          }
        }),
    );

    sending.catch((error: unknown) => this.#delivered(message.id, { delivery: 'not-sent', error: (error as Error).message }));
    };

    this.#starts.set(message.id, start);
    if (options.choice !== undefined) this.#chooses.set(message.id, sessionId);
    this.#waiting.set(sessionId, [...(this.#waiting.get(sessionId) ?? []), message.id]);
    this.#pump(sessionId);

    return message;
  }

  /** What holds the session's messages back now: a Stop on its way, an open permission request of its harness, or one whose answer has not settled; null for none. */
  #blocked(sessionId: string): MessageHold | null {
    if (this.#stopping.has(sessionId)) return { on: 'queue' };
    const session = this.deps.sessions.session(sessionId);
    let blocker: { requestId: string } | null;

    try {
      blocker = session === null ? null : (this.#adapter(session)?.permissions?.blocker(session) ?? null);
    } catch (error) {
      // What cannot be read might be an open request, so the messages wait and are tried again.
      this.deps.log(`session ${sessionId}: its permission requests could not be read: ${plainError(error)}`, 'warn');
      return { on: 'session', reason: t('session.permissionsUnread.error') };
    }

    return blocker === null ? null : { on: 'permission', requestId: blocker.requestId };
  }

  /** Forgets the session's left-open messages that are no longer open or uncertain, as one its transcript confirmed. */
  #dropSettledLeftOpen(sessionId: string): void {
    const left = this.#leftOpen.get(sessionId)?.filter((one) => ['open', 'uncertain'].includes(this.deps.conversations.message(one.id)?.delivery ?? ''));

    if (left === undefined) return;
    if (left.length === 0) this.#leftOpen.delete(sessionId);
    else this.#leftOpen.set(sessionId, left);
  }

  /** While the session has a message a stopped server left waiting, its harness must know the session's requests again before any goes. */
  #reconnecting(sessionId: string, ids: readonly string[]): MessageHold | null {
    const session = this.deps.sessions.session(sessionId);

    if (session === null || !ids.some((id) => this.#restored.has(id)) || this.#adapter(session)?.permissions?.ready?.(session) !== false) return null;
    return { on: 'session', reason: RECONNECTING };
  }

  /**
   * Starts the session's waiting messages, in the order they were sent, once nothing holds them back (design §7); until then the first shows its
   * hold and the others that they wait behind it. While the server is paused for a restart, they start once it resumes.
   */
  #pump(sessionId: string): void {
    // While the server is paused, one wake-up per session pumps the queue as it stands when the pause ends, so the messages stay in it, in order.
    if (this.#closed || this.#wakes.has(sessionId) || (this.#waiting.get(sessionId) ?? []).length === 0) {
      return;
    }

    this.#wakes.add(sessionId);
    this.deps.activity.whenResumed(() => {
      this.#wakes.delete(sessionId);
      this.#release(sessionId);
    });
  }

  /** Starts every waiting message of the session, in the order they were sent, unless something holds them back. */
  #release(sessionId: string): void {
    if (this.#closed) {
      return;
    }

    // A message that left the conversation meanwhile, as one retention pruned, is dropped: it is never sent without its row.
    const ids = (this.#waiting.get(sessionId) ?? [])
      .map((id) => this.deps.conversations.message(id))
      .filter((message): message is ConversationMessage => message !== null && message.delivery === 'open' && !message.withdrawn)
      .sort((a, b) => a.ord - b.ord)
      .map((message) => message.id);

    for (const id of this.#waiting.get(sessionId) ?? []) {
      if (!ids.includes(id)) this.#forget(id);
    }

    if (ids.length === 0) {
      this.#waiting.delete(sessionId);
      return;
    }

    // Messages a stopped server left go first: those it may have typed are settled, and those it left waiting are back in the queue. One the
    // transcript confirmed meanwhile holds nothing back.
    this.#dropSettledLeftOpen(sessionId);
    if (this.#leftOpen.has(sessionId) || this.#choicesLeft.has(sessionId) || this.#resolving.has(sessionId) || this.#restoring.has(sessionId)) {
      this.#waiting.set(sessionId, ids);
      ids.forEach((id) => this.#hold(id, { on: 'queue' }));
      // A harness may confirm a left-open message by a path that pumps nothing.
      this.#retryLater();
      return;
    }

    const blocked = this.#blocked(sessionId) ?? this.#reconnecting(sessionId, ids);

    // Still not known a minute after the start: each restored message leaves the queue and is given back rather than sent blind.
    if (blocked?.on === 'session' && blocked.reason === RECONNECTING && this.deps.now() - this.#restoredAt > RECONNECT_MS) {
      const expired = ids.filter((id) => this.#restored.has(id));

      this.#waiting.set(sessionId, ids.filter((id) => !expired.includes(id)));
      for (const id of expired) this.#delivered(id, { delivery: 'not-sent', error: t('session.reconnectFailed.error') });
      this.#pump(sessionId);
      return;
    }

    if (blocked !== null) {
      this.#waiting.set(sessionId, ids);
      ids.forEach((id, index) => this.#hold(id, index === 0 ? blocked : { on: 'queue' }));
      this.#retryLater();
      return;
    }

    // The operator's messages go before other sessions', which a harness may hold until its turn ends, so they never wait behind those.
    const fromSession = (id: string): boolean => {
      const message = this.deps.conversations.message(id);

      return message !== null && fromAnotherSession(message);
    };
    // A message with a choice goes alone, its choice and dispatch as one operation: once every message before it settled, and every message
    // after it waits until it settles.
    const inFlight = (except: string): boolean => [...this.#sending.keys()].some((id) => id !== except && this.deps.conversations.message(id)?.sessionId === sessionId);
    const go: string[] = [];
    const left: string[] = [];

    for (const id of [...ids.filter((one) => !fromSession(one)), ...ids.filter((one) => fromSession(one))]) {
      const operating = this.#operating.get(sessionId);

      if (left.length > 0 || (operating !== undefined && operating !== id)) {
        left.push(id);
      } else if (!this.#chooses.has(id)) {
        go.push(id);
      } else if (go.length > 0 || inFlight(id)) {
        left.push(id);
      } else {
        this.#operating.set(sessionId, id);
        go.push(id);
      }
    }

    if (left.length === 0) {
      this.#waiting.delete(sessionId);
    } else {
      this.#waiting.set(sessionId, left);
      left.forEach((id) => this.#hold(id, { on: 'queue' }));
    }

    for (const id of go) {
      this.#starts.get(id)?.();
    }
  }

  /** Drops what the server keeps of a message that is no longer waiting to be sent. */
  #forget(id: string): void {
    this.#starts.delete(id);
    this.#holds.delete(id);
    this.#entries.delete(id);
    this.#restored.delete(id);
    this.#settleOperation(id);
  }

  /** A message with a choice settled: the messages waiting behind it go. */
  #settleOperation(id: string): void {
    const sessionId = this.#chooses.get(id);

    if (sessionId === undefined) return;
    this.#chooses.delete(id);
    if (this.#operating.get(sessionId) === id) this.#operating.delete(sessionId);
    this.#pump(sessionId);
  }

  #pumpAll(): void {
    for (const sessionId of [...this.#waiting.keys()]) {
      this.#pump(sessionId);
    }
  }

  /** Tries the waiting messages again in a second, as for a menu the terminal's guard waits on, which no event of the server's announces. */
  #retryLater(): void {
    if (this.#retry === null && !this.#closed) {
      this.#retry = setTimeout(() => {
        this.#retry = null;
        this.#pumpAll();
      }, HELD_RETRY_MS);
    }
  }

  /** Shows a waiting message's hold to every window showing its session. */
  #hold(id: string, hold: MessageHold | null): void {
    const before = this.#holds.get(id);

    if (JSON.stringify(before ?? null) === JSON.stringify(hold)) {
      return;
    }

    if (hold === null) {
      this.#holds.delete(id);
    } else {
      this.#holds.set(id, hold);
    }

    const message = this.deps.conversations.message(id);

    if (message !== null) {
      this.#changed(message.sessionId, { type: 'message', message });
    }
  }

  /** A message as the windows show it, with its hold while it waits. */
  #messageView(message: ConversationMessage): MessageView {
    const hold = this.#holds.get(message.id);
    const from = message.fromSession === undefined ? null : this.deps.sessions.session(message.fromSession);
    // The page's sender: a session here, with its work item; a paired environment's session or Volant Code, which open nothing here.
    const { sender: other, ...stored } = message;
    const shownSender = from !== null ? { name: this.#shownName(from), workItemId: from.workItemId } : other === undefined ? null : { name: 'peer' in other ? other.peer.label : t('common.product.label') };

    return { ...itemView({ type: 'message', ...stored }), ...(hold === undefined ? {} : { hold }), ...(shownSender === null ? {} : { sender: shownSender }) };
  }

  /** A session's name on the page (`shownName`), such as `Claude s1`, or the name its parent gave a child. */
  #shownName(session: Session): string {
    return shownName(session, this.deps.models?.(session.harness).label ?? session.harness);
  }

  /**
   * Why a message for this session and launch can no longer be typed; null while it can.
   */
  #check(sessionId: string, launch: string | null): string | null {
    const session = this.deps.sessions.session(sessionId);

    if (session === null || session.state === 'ended') {
      return t('conversation.timeline.ended.note');
    }

    if ((session.launchId ?? null) !== launch) {
      return t('session.restartedWhileTyping.error');
    }

    // A child session is never current, and takes messages beside its parent.
    return session.kind === 'child' || this.deps.sessions.sessionsFor(session.workItemId).at(-1)?.id === sessionId ? null : t('session.newerSession.error');
  }

  /**
   * A typed message's outcome; a message its transcript entry already confirmed stays sent. `giveBack` asks every window showing the session to
   * put a message that was not sent back in its composer, for one whose sender this server does not know.
   */
  #delivered(id: string, outcome: DeliveryOutcome, giveBack = false): void {
    this.#sending.get(id)?.();
    this.#sending.delete(id);

    if (this.#closed) return;
    const message = this.deps.conversations.message(id);

    // Given back after the Stop it was sent before.
    if (this.#stopped.delete(id) && outcome.delivery === 'held') {
      outcome = { delivery: 'not-sent', error: t('session.stoppedUnsent.error') };
      giveBack = true;
    }

    // Its harness wrote nothing and gave it back: it waits in its session's queue again, before any message sent after it.
    if (outcome.delivery === 'held') {
      if (message !== null && message.delivery === 'open' && !message.withdrawn) {
        // Nothing of it was written, whatever paste time its harness stored before it found it could not type.
        this.deps.conversations.updateMessage(id, { queued: this.#entries.get(id) ?? { command: false }, pastedAt: null });
        this.#waiting.set(message.sessionId, [...(this.#waiting.get(message.sessionId) ?? []), id]);
        this.#hold(id, outcome.hold);
        this.#retryLater();
      } else {
        this.#forget(id);
      }

      return;
    }

    this.#hold(id, null);
    this.#starts.delete(id);
    this.#entries.delete(id);
    // No window sent a message a stopped server left waiting, so one not sent goes back to the windows showing its session.
    const restored = this.#restored.delete(id);

    giveBack ||= restored;
    this.#settleOperation(id);
    // A message with a choice may wait for this one to settle.
    if (message !== null && (this.#waiting.get(message.sessionId) ?? []).length > 0) this.#pump(message.sessionId);

    const sender = this.#senders.get(id);

    this.#senders.delete(id);
    this.#logTiming(id, message, outcome);

    if (message === null) {
      return;
    }

    // The transcript confirmed it before its typing ended.
    if (message.delivery === 'sent') {
      return;
    }

    if (outcome.delivery !== 'sent') {
      this.deps.log(`session ${message.sessionId}: message ${id} ${outcome.delivery}: ${outcome.error}`, 'warn');
    }

    // Nothing was typed, or Claude Code did not take it, so the message leaves the conversation; its last event tells the windows to drop it,
    // and the one that sent it puts its text back in the composer with why.
    if (outcome.delivery === 'not-sent') {
      // While no window shows its session, a restored operator's message keeps its row, open, until one does, so its text outlives another
      // restart too (`#refusedLeft`).
      if (restored && !fromAnotherSession(message) && this.deps.pageScopes.showing(message.sessionId).every((key) => !this.deps.pageEvents.isOpen(key))) {
        this.#refusedLeft.set(message.sessionId, [...(this.#refusedLeft.get(message.sessionId) ?? []), { id, error: outcome.error }]);
        this.#waiting.set(message.sessionId, (this.#waiting.get(message.sessionId) ?? []).filter((one) => one !== id));
        return;
      }

      this.deps.conversations.deleteMessage(id);
      this.#promptUnsent(message, outcome.error);

      // Once the message is gone, so a result it carried no longer holds its parent's work item from settling.
      if (message.fromSession !== undefined) {
        this.deps.results?.lost(message, outcome.error);
      }

      // No window sent a message from a paired environment's session or from Volant Code, so the conversation says it did not arrive; Volant Code's
      // own message, an outcome the operator decided, keeps its text, as when the session refuses it at once.
      if (message.sender !== undefined) {
        this.sessionNote(
          message.sessionId,
          'peer' in message.sender
            ? t('session.messageFromNotReached.error', { session: message.sender.peer.label, why: outcome.error })
            : t('session.notToldSession.error', { note: message.text.startsWith(VOLANT_LINE) ? message.text.slice(VOLANT_LINE.length).trim() : message.text, why: outcome.error }),
        );
      }

      // Its answers reopen with the message gone, the card's picks still in its draft; the dismissals it told are told by the next one.
      this.deps.questions.notSent(message.sessionId, id);
      this.#unsent.set(`${message.sessionId} ${message.opId}`, outcome.error);

      for (const key of [...this.#unsent.keys()].slice(0, -UNSENT_KEPT)) {
        this.#unsent.delete(key);
      }

      const gone = { ...message, delivery: 'not-sent' as const, error: outcome.error, provisional: false };

      // A refusal may come with the session's end, as when its process exited, so the windows see the ended session before the draft comes back.
      this.#sendSessions();

      giveBack &&= toComposer(message);

      // With the window that sent it and those showing its session closed, it waits for one that shows the session again.
      if (giveBack && [...(sender === undefined ? [] : [sender]), ...this.deps.pageScopes.showing(message.sessionId)].every((key) => !this.deps.pageEvents.isOpen(key))) {
        this.#toGiveBack.set(message.sessionId, [...(this.#toGiveBack.get(message.sessionId) ?? []), gone]);
      }

      this.#changed(message.sessionId, { type: 'message', message: gone }, sender, giveBack ? { giveBack: true } : {});
      return;
    }

    // A sent message waits for its harness confirmation.
    for (const settled of settleDelivery(this.deps.conversations, message.sessionId, [id], outcome.delivery === 'uncertain' ? { kind: 'uncertain', error: outcome.error } : { kind: 'sent' })) {
      this.#changed(message.sessionId, { type: 'message', message: settled });
      this.#promptUnsent(settled);
    }
  }

  /** Ends the send of each typed message this server is sending, by message ID, once its outcome is in. */
  readonly #sending = new Map<string, () => void>();
  /** What each message in a session's queue stores while it waits there (`ConversationMessage.queued`), by message ID. */
  readonly #entries = new Map<string, MessageQueued>();
  /** Each unwritten message's send, by message ID, which starts again after its harness held it, until another outcome. */
  readonly #starts = new Map<string, () => void>();
  /** Each waiting or sending message that carries a choice, by ID, with its session (`#release`). */
  readonly #chooses = new Map<string, string>();
  /** The message with a choice each session is applying and sending, by session; the session's other messages wait until it settles. */
  readonly #operating = new Map<string, string>();
  /** The sessions a Stop is on its way for, whose queues wait for it. */
  readonly #stopping = new Set<string>();
  /** The messages a harness had not settled when a Stop did, which go back to the composer if it gives them back unwritten. */
  readonly #stopped = new Set<string>();
  /** The messages waiting in each session's queue, by session ID, in the order they were sent (design §7). */
  readonly #waiting = new Map<string, string[]>();
  /** What holds each waiting message back, by message ID, as the windows show it. */
  readonly #holds = new Map<string, MessageHold>();
  /** The sessions whose queue waits for the server's pause to end. */
  readonly #wakes = new Set<string>();
  #retry: NodeJS.Timeout | null = null;
  /** Each typed message's input steps, from its typing's end until its outcome is logged. */
  readonly #steps = new Map<string, DeliverySteps>();
  readonly #repeated = new RepeatedLog((line, level) => this.deps.log(line, level), () => this.deps.now());

  /**
   * One server log line per typed message with the duration of each step of its input transaction.
   */
  #logTiming(id: string, message: ConversationMessage | null, outcome: DeliveryOutcome): void {
    const steps = this.#steps.get(id);

    this.#steps.delete(id);

    if (steps === undefined || message === null) {
      return;
    }

    const now = this.deps.now();
    const session = t('session.numbered.label', { id: String(message.sessionId) });
    const delivery = message.delivery === 'sent' ? 'sent' : outcome.delivery;

    if (delivery === 'sent') {
      const sent = steps.sent(now);

      this.deps.log(`${session}: ${sent.line}`, sent.level);
    }

    this.deps.log(`${session}: message ${id} ${delivery}, steps: ${steps.text(now)}`, 'debug');
  }

  /**
   * `seen`: replies of the window's current session that its view showed in a focused window for a second, each marked seen on its own.
   * Refused with 403 for an ID that is not a reply of that session, marking none. The windows showing the session get each marked reply again
   * and the new unread count. Marking again changes nothing, so a repeated `opId` is safe.
   */
  seen({ sessionId, ids }: Seen): ReplyTo<typeof SEEN> {
    const marked = this.deps.conversations.markSeen(sessionId, ids, this.deps.now());

    if (marked === null) {
      return { status: 403, body: { error: t('access.replyNotInSession.error'), code: REFUSAL.outOfScope } };
    }

    for (const id of marked) {
      this.#changed(sessionId, { type: 'reply', reply: this.deps.conversations.reply(id)! });
    }

    this.#unreadChanged(sessionId);

    return { status: 200, body: { unread: this.#unread(sessionId) } };
  }

  /**
   * Older items of the session the window shows: the stored ones, at once, then those retention deleted, from its harness's record.
   */
  async history({ sessionId, before, limit }: ConversationHistoryRequest): Promise<ReplyTo<typeof CONVERSATION_HISTORY>> {
    const most = Math.min(limit ?? PAGE_ITEMS, PAGE_ITEMS);
    const page = this.#storedPage(sessionId, before, most);
    const earlier = !this.gone(sessionId) && this.deps.conversations.hasEarlier(sessionId);

    if (earlier && page.items.length === 0) {
      return this.#recordPage(sessionId, before, most);
    }

    const items = page.items.filter((item) => !item.withdrawn);

    return { status: 200, body: { items: items.map((item) => (item.type === 'message' ? this.#messageView(item) : itemView(item))), more: page.more || earlier, chapters: this.#pageChapters(sessionId, items) } };
  }

  /** A page of the session's stored items; once its harness no longer has the conversation, of those no record holds. */
  #storedPage(sessionId: string, before: string | null, limit: number): ReturnType<Store['conversations']['conversation']> {
    return this.gone(sessionId) ? this.deps.conversations.ownItems(sessionId, before, limit) : this.deps.conversations.conversation(sessionId, before, limit, false);
  }

  /**
   * At most `limit` items of the session's harness record before the item `before`, with the notes kept past retention, each after the entry it
   * follows; a note whose entry the record does not hold comes before all of them. The record's order stands, since its times are not in order.
   */
  async #recordPage(sessionId: string, before: string | null, limit: number): Promise<ReplyTo<typeof CONVERSATION_HISTORY>> {
    const session = this.deps.sessions.session(sessionId);
    const adapter = session === null ? undefined : this.#adapters.get(session.harness);
    let entries: RecordItem[] | null;

    try {
      entries = session === null || adapter === undefined ? null : await adapter.record(session);
    } catch (error) {
      return { status: 409, body: { error: t('conversation.timeline.earlierUnread.error', { why: plainError(error) }) } };
    }

    if (session !== null && !this.#closed) this.#checkGone(session);

    // The pages of a session found gone meanwhile started again.
    if (session === null || this.#closed || this.gone(sessionId)) return { status: 200, body: { items: [], more: false } };
    if (entries === null) return { status: 409, body: { error: t('conversation.timeline.recordMissing.error') } };

    const ids = entries.map((entry) => entry.nativeId);
    // An item retention took while the page still showed it: the entries up to the one before it are older.
    const after = before === null ? undefined : this.deps.conversations.prunedAfter.get(before);
    const end = before?.startsWith(RECORD_ID) === true ? Math.max(0, ids.indexOf(before.slice(RECORD_ID.length))) : after === null ? 0 : (after === undefined ? 0 : ids.lastIndexOf(after) + 1) || this.deps.conversations.prunedEntries(sessionId, ids);
    const start = Math.max(0, end - limit);
    const known = new Set(ids);
    const notes = this.deps.conversations.keptNotes(sessionId);
    const notesAfter = (id: string) => notes.filter((one) => one.follows === id).map(({ note }) => itemView({ type: 'reply', ...note }));
    // Before every stored item, whose places count up from 1.
    const place = (at: number): number => at - entries.length;
    const items = entries.slice(start, end).flatMap((entry, offset) => [recordView(session, entry, place(start + offset)), ...notesAfter(entry.nativeId).map((note, nth) => ({ ...note, ord: place(start + offset) + (nth + 1) / (notes.length + 1) }))]);
    const unplaced = start > 0 ? [] : notes.filter((one) => !known.has(one.follows)).map(({ note }, nth) => ({ ...itemView({ type: 'reply', ...note }), ord: place(-notes.length + nth) }));

    return { status: 200, body: { items: [...unplaced, ...items], more: start > 0, ...(start > 0 ? { cursor: `${RECORD_ID}${ids[start]!}` } : {}) } };
  }

  /**
   * The display turns of a session's kept items, each with its chapters (`turnChapters`): from its messages and replies, its stage reports and
   * the counts stored for its finished turns, or else its calls as last read while it runs. A session running only background work is not in a
   * turn (`inTurn`), as the page's turn row has it; a message not in the transcript yet, such as one held or queued, or one sent that no
   * transcript line confirmed (`unconfirmed`, which may never have reached the harness), starts no turn (`pending`) until a line confirms it.
   * Finished turns with no counts stored that a later turn followed or whose session is idle, as one that just ended or ended while the server was down,
   * are counted now (`#count`); not one paused on background work, which may go on.
   */
  #turns(sessionId: string): TurnChapters[] {
    const session = this.deps.sessions.session(sessionId);

    if (session === null) return [];
    const native = this.deps.conversations.nativeIds(sessionId);
    const items = this.deps.conversations.conversation(sessionId, null, CONVERSATION_RETENTION, false).items.map((item) =>
      item.type === 'message'
        ? { id: item.id, type: item.type, at: item.at, native: native.get(item.id) ?? [], withdrawn: item.withdrawn, pending: !inTranscript(item) || item.delivery === 'unconfirmed' }
        : { id: item.id, type: item.type, at: item.at, native: native.get(item.id) ?? [], withdrawn: item.withdrawn, provisional: !inTranscript(item), kind: item.kind, opening: item.opening },
    );
    const counted = this.deps.conversations.turnCalls(sessionId);
    const chaptersWith = (counts: ReadonlyMap<string, readonly ChapterCount[]>): TurnChapters[] =>
      turnChapters(items, this.deps.conversations.stageReports(sessionId), counts, inTurn(session.state, backgroundCounts(session) !== null), session.kind === 'child', session.turnAt ?? null);
    const stored = chaptersWith(counted);
    const live = this.#liveCalls.get(sessionId);
    // The calls go to the chapters the turns have now, so those of an update that became its turn's final reply move with it.
    const turns = live === undefined ? stored : chaptersWith(new Map([...stored.filter((turn) => !counted.has(turn.id)).map((turn) => [turn.id, chapterCounts(turn, live)] as const), ...counted]));

    const uncounted = (inTurn(session.state, false) ? turns.slice(0, -1) : turns).filter((turn) => turn.finished && turn.messageId !== null && !counted.has(turn.messageId));

    if (uncounted.length > 0) void this.#count(session, uncounted);

    return turns;
  }

  /**
   * Reads the session's calls from its harness's record once and stores the chapter counts of each of `turns` (`chapterCalls`); none for a
   * record that is gone. A read that fails is logged and tried again the next time the turns are read.
   */
  async #count(session: Session, turns: readonly TurnChapters[]): Promise<void> {
    const read = this.#adapters.get(session.harness)?.toolCalls;

    if (read === undefined || this.#counting.has(session.id)) return;
    this.#counting.add(session.id);
    const earlier = this.deps.conversations.turnCalls(session.id);

    try {
      const calls = await read.call(this.#adapters.get(session.harness), session);

      if (this.#closed) return;

      for (const turn of turns) {
        this.deps.conversations.setTurnCalls(session.id, turn.messageId!, calls === null ? [] : chapterCounts(turn, calls));
      }
      // Turns counted by an older build, which left out calls that also reported to Volant Code; a record may no longer hold the oldest. Only those
      // with stored counts: this read may miss calls of a turn that finished during it, or that is paused for background work.
      for (const turn of calls === null ? [] : this.#turns(session.id)) {
        const counts = turn.finished && turn.messageId !== null && earlier.has(turn.messageId) ? chapterCounts(turn, calls!) : [];

        if (counts.length > 0) this.deps.conversations.setTurnCalls(session.id, turn.messageId!, counts);
      }
      if (!this.#inTurn(session.id)) this.#liveCalls.delete(session.id);
      this.#repeated.recovered(`tool calls ${session.id}`, `session ${session.id}: its tool calls were read`);
      this.#chaptersChanged(session.id);
    } catch (error) {
      this.#repeated.warn(`tool calls ${session.id}`, `session ${session.id}: its tool calls could not be read: ${plainError(error)}`);
    } finally {
      this.#counting.delete(session.id);
    }
  }

  /**
   * The chapters of each turn with an item among `items`, a page of the session's items, recorded as sent to page `key` for a hello. An older
   * page records none, since the page keeps the turns it holds and still needs the event for a turn that changed.
   */
  #pageChapters(sessionId: string, items: ReadonlyArray<{ id: string }>, key?: string): TurnView[] {
    const shown = new Set(items.map((item) => item.id));
    const turns = items.length === 0 || this.gone(sessionId) ? [] : this.#turns(sessionId).filter((turn) => turn.itemIds.some((id) => shown.has(id))).map(turnView);

    if (key !== undefined) {
      for (const turn of turns) this.deps.pageEvents.remember(key, chapterSlot(sessionId, turn.id), turn);
      // A page opened while a turn runs gets its calls.
      this.#chaptersChanged(sessionId, true);
    }

    return turns;
  }

  /**
   * The session's turns may have changed, and its tool calls too with `calls`: sends its pages the changed ones once `TURN_CHAPTERS_MS` passed,
   * so a burst of writes sends one event.
   */
  #chaptersChanged(sessionId: string, calls = false): void {
    if (this.#closed) return;
    if (calls) this.#callsDue.add(sessionId);
    if (this.#chapterTimers.has(sessionId)) return;
    const timer = setTimeout(() => {
      this.#chapterTimers.delete(sessionId);
      this.#sendChapters(sessionId);
      void this.#readCalls(sessionId);
    }, TURN_CHAPTERS_MS);

    timer.unref();
    this.#chapterTimers.set(sessionId, timer);
  }

  /**
   * Reads the calls of a session in a turn that a page shows, when they may have changed, so each chapter's count rises while the turn runs. The
   * whole record is read, so the next read waits ten times as long as this one took, at least `LIVE_CALLS_MS`, and then reads what changed
   * meanwhile. A read that fails keeps the calls last read.
   */
  async #readCalls(sessionId: string): Promise<void> {
    const session = this.deps.sessions.session(sessionId);
    const read = session === null ? undefined : this.#adapters.get(session.harness)?.toolCalls;

    if (this.#closed || !this.#callsDue.has(sessionId) || this.#callsPaced.has(sessionId)) return;
    if (session === null || read === undefined || !inTurn(session.state, backgroundCounts(session) !== null) || this.#openPages(sessionId).length === 0) return;
    const started = performance.now();

    this.#callsDue.delete(sessionId);
    this.#callsPaced.set(sessionId, null);

    try {
      const calls = await read.call(this.#adapters.get(session.harness), session);

      if (this.#closed) return;
      // Of a turn that ended meanwhile, the count for good has them (`#count`).
      if (this.#inTurn(sessionId)) this.#liveCalls.set(sessionId, calls ?? []);
      this.#repeated.recovered(`tool calls ${sessionId}`, `session ${sessionId}: its tool calls were read`);
      this.#sendChapters(sessionId);
    } catch (error) {
      this.#repeated.warn(`tool calls ${sessionId}`, `session ${sessionId}: its tool calls could not be read: ${plainError(error)}`);
    }

    if (this.#closed) return;
    const timer = setTimeout(() => {
      this.#callsPaced.delete(sessionId);
      void this.#readCalls(sessionId);
    }, Math.max(LIVE_CALLS_MS, 10 * (performance.now() - started)));

    timer.unref();
    this.#callsPaced.set(sessionId, timer);
  }

  /** Whether the session is in a turn, or runs its background work. */
  #inTurn(sessionId: string): boolean {
    return inTurn(this.deps.sessions.session(sessionId)?.state ?? 'ended', false);
  }

  /** The pages open now that show the session. */
  #openPages(sessionId: string): string[] {
    return this.deps.pageScopes.showing(sessionId).filter((key) => this.deps.pageEvents.isOpen(key));
  }

  /** Sends each page showing the session the turns whose chapters differ from those it was last sent. */
  #sendChapters(sessionId: string): void {
    const keys = this.#openPages(sessionId);

    if (this.#closed || keys.length === 0 || this.gone(sessionId)) return;
    const turns = this.#turns(sessionId).map(turnView);

    for (const key of keys) {
      const changed = turns.filter((turn) => this.deps.pageEvents.changed(key, chapterSlot(sessionId, turn.id), turn));

      if (changed.length > 0) this.deps.pageEvents.notify(key, TURN_CHAPTERS, { sessionId, turns: changed });
    }
  }

  /**
   * `conversation-tool-calls` (`CONVERSATION_TOOL_CALLS`): a page of a chapter's call labels, read from the session's harness record through its
   * adapter's `toolCalls` on each ask and assigned to chapters as its turn's counts were (`chapterCalls`): the newest `TOOL_CALLS_FIRST` with `before` null, else
   * up to `TOOL_CALLS_MORE` before the call `before` counts from the oldest. `gone` for a chapter no longer kept, a harness that reads no calls,
   * or a record that no longer holds them; 409 when the read failed.
   */
  async toolCalls({ sessionId, chapterId, before }: ToolCallsRequest): Promise<ReplyTo<typeof CONVERSATION_TOOL_CALLS>> {
    const session = this.deps.sessions.session(sessionId);
    const read = session === null ? undefined : this.#adapters.get(session.harness)?.toolCalls;

    if (session === null || read === undefined) {
      return { status: 200, body: { gone: true } };
    }

    let calls: RecordCall[] | null;

    try {
      calls = await read.call(this.#adapters.get(session.harness), session);
    } catch (error) {
      return { status: 409, body: { error: t('session.toolCallsUnread.error', { why: plainError(error) }) } };
    }

    const turn = this.#turns(sessionId).find((one) => one.chapters.some((chapter) => chapter.id === chapterId && chapter.count > 0));
    const labels = (calls === null || turn === undefined ? [] : (chapterCalls(turn, calls).get(chapterId) ?? [])).map((call) => call.label);

    if (labels.length === 0) {
      return { status: 200, body: { gone: true } };
    }
    const end = before === null ? labels.length : Math.min(before, labels.length);
    const start = Math.max(0, end - (before === null ? TOOL_CALLS_FIRST : TOOL_CALLS_MORE));

    return { status: 200, body: { calls: labels.slice(start, end), more: start } };
  }

  /**
   * `commands` (`COMMANDS`): the slash commands the window's current session offers, for the composer's list:
   * the built-ins, then the skills its transcript lists, then its command folders' files. It only reads.
   */
  async commands({ sessionId }: SessionRead): Promise<ReplyTo<typeof COMMANDS>> {
    const session = this.deps.sessions.session(sessionId);
    const list = session === null ? [] : ((await this.#adapter(session)?.commands(session)) ?? []);

    const folders = session === null ? [] : ((await this.deps.commandFolders?.(session)) ?? []);
    const own = await commandsOf(folders, (folder, error) => this.deps.log(`commands: could not read the command folder ${folder}: ${String(error)}`, 'warn'));

    return { status: 200, body: { commands: firstOfName([...list, ...own]) } };
  }
}

/**
 * Open messages as their typing settles them: those pasted at the same time into the same launch were typed as one, in the order they were sent;
 * any other alone.
 */
export function pastedTogether(messages: readonly ConversationMessage[]): ConversationMessage[][] {
  const groups = new Map<string, ConversationMessage[]>();

  for (const message of messages) {
    const key = message.pastedAt === null ? `alone ${message.id}` : `${message.pastedAt} ${message.launch ?? ''}`;

    groups.set(key, [...(groups.get(key) ?? []), message]);
  }

  return [...groups.values()].map((group) => [...group].sort((a, b) => a.ord - b.ord));
}

/** The text a message is sent as: its words, after the tags Volant Code puts before a dictated message. A harness's terminal escapes it itself. */
/** What a message stores while it waits in its session's queue: what its send needs after a server restart. */
function queueEntry(options: { command: boolean; guard?: unknown; choice?: unknown }): MessageQueued {
  return { command: options.command, ...(options.choice === undefined ? {} : { choice: true as const }), ...(options.guard === undefined ? {} : { guard: true as const }) };
}

export function typedText(message: Pick<ConversationMessage, 'origin' | 'text'>): string {
  return `${messageTags(message.origin === 'voice')}${message.text}`;
}

/** How many not-sent `opId`s the service remembers, for a `send` repeated after its message left the conversation. */
const UNSENT_KEPT = 100;

/** A slash command as `send` types it unescaped: `/name`, then arguments on the same line. */
const SLASH_COMMAND = /^\/[\w:.-]+(?: [^\n]*)?$/;

/** An earlier session as a page's dropdown lists it, under the name `#sessionName` gives it. */
function sessionEntry(session: Session, title: string, shown: HarnessSessionView): SessionEntry {
  const view = sessionView(session, shown, false);

  return { sessionId: session.id, title, state: view.state, startedAt: session.startedAt, harness: session.harness, ...(session.parentId == null ? {} : { parentId: session.parentId }) };
}

/** The real path of the file an artifact tag names, or why it is no artifact: none, not a file, in a `.git` folder, or in the Volant Code folder but for its artifacts. */
export function taggedFile(path: string, cwd: string | null, volantFolder: string | undefined): { real: string } | { why: string } {
  const wanted = localTarget(path, cwd);

  if (wanted === null) {
    return { why: t('session.artifact.notLocal.error') };
  }

  const real = realPathSync(wanted);
  let file: boolean | null = null;

  try {
    file = real === null ? null : statSync(real).isFile();
  } catch {
    // Gone since it was resolved.
  }

  if (real === null || file === null) {
    return { why: t('session.artifact.noFile.error') };
  }

  if (!file) {
    return { why: t('session.artifact.notFile.error') };
  }

  if (inGit(real)) {
    return { why: t('session.artifact.inGit.error') };
  }

  // A folder that does not exist holds nothing.
  const top = volantFolder === undefined ? null : realPathSync(volantFolder);

  return top !== null && inVolantFolder(top, real) ? { why: t('session.artifact.inVolant.error') } : { real };
}
