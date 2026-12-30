import { t } from '@volant/shared/language/serverTexts';
import { PERMISSION_MODES } from '@volant/domain/harnesses/harness';
import { isCodexPermissionMode } from '../settings.js';
import { createHash } from 'node:crypto';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import { detectedVersion } from '@volant/core/shapes';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Session } from '@volant/domain/model';
import type { AnswerGuard, ConversationAdapter, ConversationPorts, ConversationSink, DeliveryOutcome, ModelSwitch, ModelSwitching, PermissionRequests, RecordCall, RecordItem, ResolveGuard, SendGuard } from '@volant/domain/contract/conversation';
import { runningLabel } from '@volant/domain/conversation/tools';
import { STANDARD_SPEED } from '@volant/shared/models';
import type { MessageHold, PermissionAnswer, PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import { answerRefusal } from '@volant/domain/conversation/permissions';
import { redactCredentials } from '@volant/domain/reports/credential';
import type { NativeRequest, SlashCommand } from '@volant/shared/routes/sessionRoutes';
import type { PermissionDecision } from '@volant/shared/conversation/permission';
import { AppServerError, CodexRestarting, object } from '../app-server/appServer.js';
import type { AppServer, Json } from '../app-server/appServer.js';
import { ROLLOUT_WAIT_MS, items, networkAccess, notMaterialized, rolloutEmpty } from '../app-server/appServerRunner.js';
import type { AppServerRunner, TurnOverrides } from '../app-server/appServerRunner.js';
import { settingsDifferences, startSettings, threadSettings } from '../app-server/threadSettings.js';
import type { ThreadSettings } from '../app-server/threadSettings.js';
import { isThread, PERMISSION_PROMPT } from '../view.js';
import { codexCalls, codexToolLabel } from './tools.js';

/** A guardian warning that only reports an approval of Codex's automatic review, as `Automatic approval review approved (risk: low, …): …`. */
const AUTO_APPROVED = /^Automatic approval review approved\b/i;

/** How long an interrupt waits for Codex to report its turn completed. */
export const INTERRUPT_MS = 30_000;
const COMMAND = 'item/commandExecution/requestApproval';
const FILE_CHANGE = 'item/fileChange/requestApproval';
/** The decisions offered when Codex sends no `availableDecisions`, as on every file change (design §6.1, open question 2 built as (a)). */
const FALLBACK = new Map<string, readonly string[]>([
  [COMMAND, ['accept', 'cancel']],
  [FILE_CHANGE, ['accept', 'acceptForSession', 'cancel']],
]);
/** How often a Deny and stop whose turn's end was missed rereads the thread. */
const STOP_READ_MS = 5_000;
/** How long a reply's new text waits before the page shows it, so a burst of deltas is stored once. */
export const PARTIAL_MS = 250;
/** The longest note a retry or warning makes. */
const NOTE_CHARS = 300;
/** How the `warning` starts that Codex sends when it repeats a request over HTTPS; the turn can then wait long without another event. */
const HTTPS_FALLBACK = 'Falling back from WebSockets to HTTPS transport.';

/** Whether Codex refused to read a thread because it no longer has it, so its tool calls are gone. */
function threadGone(error: unknown): boolean {
  return error instanceof AppServerError && error.refused && /not found|no rollout|missing source rollout|not materialized|does not exist/i.test(error.message);
}

/** Whether Codex refused a read because it knows no thread with the ID ("thread not loaded: <id>", Codex CLI 0.180.0); one it knows it reads unloaded. */
function threadUnknown(error: unknown): boolean {
  return error instanceof AppServerError && error.refused && /^thread not loaded/i.test(error.message);
}

/** The items of a thread's turns, in order, each with when its turn started, epoch milliseconds. */
function historyItems(turns: readonly Json[]): Array<{ item: Json; at: number }> {
  return turns.flatMap((turn) => items(turn).map((item) => ({ item, at: Number(turn['startedAt'] ?? 0) * 1_000 })));
}

/** A thread item as a message or reply, `at` where it has no time of its own; null for any other item. */
function recordItem(item: Json, at: number): RecordItem | null {
  if (typeof item['id'] !== 'string') return null;
  const own = { nativeId: item['id'], at: typeof item['completedAtMs'] === 'number' ? item['completedAtMs'] : at };

  if (item['type'] === 'userMessage') {
    const content = Array.isArray(item['content']) ? item['content'].map(object) : [];

    return { type: 'message', ...own, text: content.filter((one) => one['type'] === 'text').map((one) => String(one['text'] ?? '')).join('\n') };
  }

  // A commentary message is progress within the turn, which the view dims.
  return item['type'] === 'agentMessage' && typeof item['text'] === 'string' ? { type: 'reply', ...own, text: item['text'], aside: item['phase'] === 'commentary' } : null;
}

/**
 * The decision an `availableDecisions` entry gives on a card, or null when Volant Code does not offer it (design §3.2): `decline` never, since
 * Codex's own refusal is `cancel`, which also ends the turn; `acceptWithExecpolicyAmendment` as a rule saved in Codex's rules
 * (`~/.codex/rules/default.rules`, measured 2026-12-12); a network amendment, whose rule's place is not known, never.
 */
export function approvalDecision(method: string, entry: unknown): Omit<PermissionDecision, 'id'> | null {
  if (entry === 'accept') return { kind: 'allow-once', label: t('harness.allowOnce.label') };
  if (entry === 'cancel') return { kind: 'deny', label: t('codex.denyAndStop.label') };
  if (entry === 'acceptForSession' && method === FILE_CHANGE) return { kind: 'allow-always', label: t('codex.allowFiles.label') };
  const pattern = object(object(entry)['acceptWithExecpolicyAmendment'])['execpolicy_amendment'];

  // Each token is its own code span, so `["echo", "a b"]` never reads as `["echo", "a", "b"]`; a token a code span cannot show is not offered.
  if (method === COMMAND && Array.isArray(pattern) && pattern.length > 0 && pattern.every((token) => typeof token === 'string' && token !== '' && !token.includes('`'))) {
    return { kind: 'allow-always', label: t('codex.allowCommands.tip', { commands: pattern.map((token) => `\`${token}\``).join(' ') }) };
  }

  return null;
}

/** A Deny and stop this server sent, which holds the session's messages until the turn it canceled has ended. */
interface Stop {
  requestId: string;
  threadId: string;
  turnId: string;
  launch: string | null;
  /** The connection that would hear the turn's end; after it is lost, a read of the thread settles it. */
  connection: string;
  readAt: number;
  reading: boolean;
  /** Whether a read of the thread showed no end of the turn it canceled, logged once. */
  unknown?: boolean;
}

/** What an MCP server asks, and the page it wants opened, as plain text, since the server chose the address; a verification request has a title and description instead of a message. */
function elicitationTitle(params: Json): string {
  const text = [params['message'], params['title'], params['description']].filter((one) => typeof one === 'string' && one !== '').join('\n');

  return [t('codex.mcpAsks.note', { server: String(params['serverName']), text }), params['url']].filter((one) => typeof one === 'string').join('\n\n');
}

/** The statuses of a turn that has ended. */
const TURN_ENDED = new Set(['completed', 'interrupted', 'failed']);

/**
 * What a read of a thread's turns says of one turn: ended, still running, or unknown, as when the read does not hold it (a thread Codex has
 * not materialized reads as none) or holds a status Volant Code does not know.
 */
function turnOutcome(turns: readonly Json[], turnId: string): 'ended' | 'running' | 'unknown' {
  const status = turns.find(turn => turn['id'] === turnId)?.['status'];

  return typeof status !== 'string' ? 'unknown' : TURN_ENDED.has(status) ? 'ended' : status === 'inProgress' ? 'running' : 'unknown';
}

/** An approval request Codex sent on a connection, and what became of this server's answer to it. */
interface Approval {
  sessionId: string;
  /** The launch it was asked under; a later launch never shows or answers it. */
  launch: string | null;
  connection: string;
  nativeId: string | number;
  method: string;
  params: Json;
  /** Each `availableDecisions` entry by its ID; an offered one goes back unchanged as the answer. */
  entries: Map<string, unknown>;
  card: PermissionRequest;
  /** This server's answer is being sent. */
  claimed: boolean;
  /** This server's answer reached Codex; kept until its `serverRequest/resolved`, so that notice ends nothing. */
  answered: boolean;
  /** Its end was reported. */
  ended: boolean;
}

export interface CodexConversationDeps {
  appServer: AppServer;
  runner: AppServerRunner;
  store: { sessions: ConversationPorts['store']['sessions']; conversations: Pick<ConversationPorts['store']['conversations'], 'openMessages' | 'updateMessage' | 'message' | 'hasTranscriptEntry' | 'prunedEntries'> };
  /** The latest Codex session with the thread ID, so an event never reaches another harness's session with the same native ID. */
  sessionByNativeId(threadId: string): Session | null;
  /** Where the session's conversation items go; asked once per session. */
  sink(session: Session): ConversationSink;
  now(): number;
  log(line: string, level?: LogLevel): void;
  viewChanged(calls?: string): void;
  /** An approval ended (design §3.3): the server notes it and releases the messages it held. */
  permissionEnded?(sessionId: string, request: PermissionRequest, end: PermissionEnd): void;
  /** A switch of the session's model, effort or speed went with its message's `turn/start`: the server records it. */
  modelSwitched?(sessionId: string, launchId: string | null, to: ModelSwitch, resolved: string | null): void;
}

/** A switch as a `turn/start` carries it: the model's ID, the effort, and the service tier, null for the standard one (M193). */
export function turnOverrides(to: ModelSwitch): TurnOverrides {
  return {
    ...(to.model === undefined ? {} : { model: to.model.id }),
    ...(to.effort == null ? {} : { effort: to.effort }),
    ...(to.speed === undefined ? {} : { serviceTier: to.speed === null || to.speed === STANDARD_SPEED ? null : to.speed }),
  };
}

/** Codex history and structured events, with message confirmation by client ID. No terminal or transcript parsing. */
export class CodexConversationAdapter implements ConversationAdapter {
  #logs = new Map<string, ConversationSink>();
  #followed = new Map<string, string>();
  /** Open questions and requests answered only in the terminal, by ID. */
  #requests = new Map<string, { sessionId: string; connection: string; nativeId: string | number; view: NativeRequest }>();
  /** Command and file change approvals, by ID `<connection>:<request id>` (design §6.1). */
  #approvals = new Map<string, Approval>();
  /**
   * Each session's Deny and stop until the turn it canceled has ended: its `turn/completed`, or after the connection was lost a read of the thread
   * that shows that turn ended.
   */
  #stopping = new Map<string, Stop>();
  /** The connection each session's latest approval, or request the Console answers, came on; a session waiting on one with none on the current connection waits on one unseen. */
  #seen = new Map<string, string>();
  readonly #unlistenLost: () => void;
  /** Codex approvals as permission cards. */
  readonly permissions: PermissionRequests;
  #commands = new Map<string, SlashCommand[]>();
  #skillPaths = new Map<string, Map<string, string>>();
  #retryAt = new Map<string, number>();
  #errors = new Map<string, string>();
  /** When a read of each session's thread was first refused because Codex had not written its rollout yet. */
  #rolloutWait = new Map<string, number>();
  #buffered = new Map<string, Json[]>();
  #uncertainChecks = new Map<string, number>();
  /**
   * Each file change item running, by `<session ID>:<item ID>`, with the connection and turn it came on, for an approval's card to show its
   * diffs; released when the item or its turn completes, the connection is lost or the session ends. A card keeps the text it already shows.
   */
  #fileChanges = new Map<string, { sessionId: string; launch: string | null; connection: string; turnId: string; item: Json }>();
  /** The model and effort of each thread's latest `thread/settings/updated`, by session. */
  #current = new Map<string, ThreadSettings & { launch?: string | null | undefined }>();
  /** The model Codex runs each session's turn on instead of the thread's, until the turn ends: the next turn asks for the thread's again. */
  #rerouted = new Map<string, { launch: string | null; model: string }>();
  /** The launch in which Codex reported, by session, that its running turn retries the model, until the turn continues or ends. */
  #retrying = new Map<string, string | null>();
  /** The first model seen in a thread's `thread/settings/updated`, and the differences last noted, by session. */
  #settings = new Map<string, { model: string | null; noted: string }>();
  /** Interrupts waiting for their turn's `turn/completed`, by thread and turn ID. */
  #interrupts = new Map<string, () => void>();
  /** Each session's tool calls running now, by item ID, oldest first, under the launch they started in, for the turn row (`activity`). */
  #running = new Map<string, { launch: string | null; calls: Map<string, string> }>();
  /** Each reply Codex is writing, by item ID, from its `item/started` on this connection; `shown` once the page has a part of it. */
  readonly #writing = new Map<string, { session: Session; item: Json; text: string; at: number; shown: boolean; timer: NodeJS.Timeout | null }>();
  readonly #unlisten: () => void;
  /** The requests no session shows that were logged, by method and thread, so each is logged once. */
  readonly #unshown = new Set<string>();
  #closed = false;
  /**
   * A thread switches its model, effort and service tier on a `turn/start`, from that turn on (M193), so it has no `switch`: the switch goes with
   * the message that carries it (`SendGuard.switch`).
   */
  readonly models: ModelSwitching = {
    switches: () => ({ model: true, effort: true, speed: true }),
    running: (session) => {
      const settings = this.#current.get(session.id) ?? this.deps.runner.startSettings(session) ?? undefined;

      const rerouted = this.#rerouted.get(session.id);
      // Codex reports the thread idle before it ends the turn, and an idle session names the model its next turn asks for.
      const other = (session.state === 'running' || session.state === 'waiting') && rerouted?.launch === (session.launchId ?? null) ? rerouted.model : null;

      return settings === undefined ? null : { model: other ?? settings.model, effort: settings.effort, speed: settings.serviceTier === 'default' ? STANDARD_SPEED : settings.serviceTier };
    },
  };

  readonly permissionsConfig: NonNullable<ConversationAdapter['permissionsConfig']> = {
    current: (session) => {
      const settings = this.#current.get(session.id);
      if (settings === undefined || settings.launch !== session.launchId) return null;
      const mode = PERMISSION_MODES.find((one) => {
        const expected = startSettings(one, null);
        return settings.approvalPolicy === expected.approvalPolicy && settings.approvalsReviewer === expected.approvalsReviewer
          && settings.sandbox === expected.sandbox && (settings.network === null || networkAccess(one) === null || settings.network === networkAccess(one));
      });
      // A session started in a retired mode keeps it until it ends, and shows it.
      return mode ?? (session.permissionMode != null && !isCodexPermissionMode(session.permissionMode) ? session.permissionMode : t('codex.customMode.label'));
    },
    switch: async (session, mode, check) => {
      const before = this.#current.get(session.id);
      await this.deps.runner.setPermissionMode(session, mode, check);
      // If the notification follows the reply, ignore the old mode until it arrives.
      if (before && this.#current.get(session.id) === before) before.launch = null;
    },
  };

  constructor(private readonly deps: CodexConversationDeps) {
    this.#unlisten = deps.appServer.listen(event => this.#event(event));
    this.#unlistenLost = deps.appServer.listenLost(() => this.#lost());
    this.permissions = {
      open: (session) => this.#open(session),
      blocker: (session) => this.#blocker(session),
      // Its approvals are known once its conversation poll followed the thread under its current subscription.
      ready: (session) => !this.supports(session) || session.nativeSessionId === null || session.state === 'starting' || session.state === 'ended' || this.#followed.get(session.id) === this.#revision(session),
      answer: (session, id, answer, from, guard) => this.#answerApproval(session, id, answer, from, guard),
    };
  }
  supports(session: Session): boolean { return isThread(session); }
  cannotSend(session: Session): string | null { return this.#errors.get(session.id) ?? this.restarting(); }
  restarting(): string | null { return this.deps.appServer.restarting ? t('codex.restarting.error') : null; }
  close(): void { this.#settleReplies(() => true); this.#closed = true; this.#unlisten(); this.#unlistenLost(); this.#logs.clear(); this.#requests.clear(); this.#approvals.clear(); this.#running.clear(); }
  commands(session: Session): SlashCommand[] { return this.#commands.get(session.id) ?? []; }
  /** The tool calls the session's launch runs now, as the turn row shows them; null for none. */
  activity(session: Session): string | null {
    const running = this.#running.get(session.id);

    return running === undefined || running.launch !== (session.launchId ?? null) ? null : runningLabel([...running.calls.values()]);
  }

  turnWarning(session: Session): string | null {
    return this.#retrying.get(session.id) === (session.launchId ?? null) ? t('codex.retrying.status') : null;
  }

  #retries(session: Session): void {
    if (this.turnWarning(session) !== null) return;
    this.#retrying.set(session.id, session.launchId ?? null);
    this.deps.viewChanged();
  }

  /** The thread's tool calls, read from its history; null once Codex no longer has the thread. */
  async toolCalls(session: Session): Promise<RecordCall[] | null> {
    if (session.nativeSessionId === null) return null;

    try {
      return codexCalls(await this.deps.runner.history(session.nativeSessionId));
    } catch (error) {
      if (threadGone(error)) return null;
      throw error;
    }
  }

  /** The thread's messages and replies, read from its history; null once Codex no longer has the thread. */
  async record(session: Session): Promise<RecordItem[] | null> {
    if (session.nativeSessionId === null) return null;

    try {
      return historyItems(await this.deps.runner.history(session.nativeSessionId)).flatMap(({ item, at }) => recordItem(item, at) ?? []);
    } catch (error) {
      if (threadGone(error)) return null;
      throw error;
    }
  }

  /** The ended sessions whose thread Codex last said it no longer has. */
  readonly #gone = new Set<string>();

  gone(session: Session): boolean { return this.#gone.has(session.id); }

  /** Asks Codex whether it still has an ended session's thread, on each open; a failure that says nothing of the thread changes nothing. */
  async #checkGone(session: Session): Promise<void> {
    const gone = await this.deps.runner.hasTurns(session.nativeSessionId!).then(() => false, (error: unknown) => (threadGone(error) || threadUnknown(error) ? true : null));
    if (gone === null || this.#closed || gone === this.#gone.has(session.id)) return;
    if (gone) this.#gone.add(session.id);
    else this.#gone.delete(session.id);
    this.deps.viewChanged();
  }

  requests(session: Session): NativeRequest[] { return [...this.#requests.values()].filter(r => r.sessionId === session.id && r.connection === this.deps.appServer.connection).map(r => r.view); }

  /**
   * Notes in the conversation a change of the thread's model, approvals, sandbox or collaboration mode away from what Volant Code started it
   * with, as Codex's terminal makes with /model, /permissions or Shift+Tab, and their return; every later turn runs under them, the server's
   * included. The instructions and service tier a terminal's first turn sets are not noted: they change neither.
   */
  #settingsChanged(session: Session, now: ThreadSettings): void {
    const start = this.deps.runner.startSettings(session);
    const before = this.#settings.get(session.id);
    if (start === null) return;
    const model = before?.model ?? now.model;
    const differences = settingsDifferences(start, now, model).join('; ');
    this.#settings.set(session.id, { model, noted: differences });
    if (differences === (before?.noted ?? '')) return;
    const text = differences === ''
      ? t('codex.settingsBack.note')
      : t('codex.settingsChanged.note', { changes: differences });
    this.deps.log(`session ${session.id}: ${text}`);
    this.#log(session).note(text);
  }

  #log(session: Session): ConversationSink {
    let log = this.#logs.get(session.id);
    if (log === undefined) {
      log = this.deps.sink(session);
      this.#logs.set(session.id, log);
    }
    return log;
  }

  #revision(session: Session): string { return `${this.deps.appServer.generation}/${this.deps.runner.subscription(session)}/${session.launchId ?? ''}`; }

  async poll(sessions: Session[]): Promise<void> {
    this.#sweep(sessions);
    for (const session of sessions.filter(s => this.supports(s) && !s.releasing && s.state !== 'starting' && s.state !== 'ended' && s.nativeSessionId !== null)) {
      if ((this.#retryAt.get(session.id) ?? 0) > this.deps.now()) continue;
      const uncertain = this.deps.store.conversations.openMessages().some(m => m.sessionId === session.id && m.delivery === 'uncertain');
      const changed = this.#followed.get(session.id) !== this.#revision(session);
      if (!changed && (!uncertain || (this.#uncertainChecks.get(session.id) ?? 0) >= 3)) continue;
      if (changed) this.#uncertainChecks.delete(session.id);
      if (uncertain) this.#uncertainChecks.set(session.id, (this.#uncertainChecks.get(session.id) ?? 0) + 1);
      try {
        const thread = await this.deps.runner.follow(session);
        if (this.#closed) return;
        await this.#history(session);
        if (this.#closed) return;
        this.#followed.set(session.id, this.#revision(session));
        for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
        this.#buffered.delete(session.id);
        await this.#skills(session).catch(error => this.deps.log(`Codex skill list unavailable: ${String(error)}`, 'warn'));
        this.#errors.delete(session.id);
        this.#rolloutWait.delete(session.id);
      } catch (error) {
        // A thread whose first turn has just started cannot be read until Codex writes its rollout, within a second: the next poll reads it
        // again, and only a rollout still empty `ROLLOUT_WAIT_MS` after the first refusal says the conversation is unavailable.
        if (rolloutEmpty(error)) {
          const since = this.#rolloutWait.get(session.id) ?? this.deps.now();
          this.#rolloutWait.set(session.id, since);
          if (this.deps.now() - since < ROLLOUT_WAIT_MS) {
            this.#errors.delete(session.id);
            continue;
          }
        }
        // A thread with no turn yet, as one started elsewhere before its first message, cannot be joined or read: its conversation is empty, not
        // broken, and the next poll tries again until Codex has materialized it.
        if (notMaterialized(error)) {
          this.#errors.delete(session.id);
          this.#retryAt.set(session.id, this.deps.now() + 5_000);
          if (!this.#closed) this.deps.viewChanged();
          continue;
        }
        // The daemon still answers reads, so what its turn writes shows until a new daemon takes the thread.
        if (error instanceof CodexRestarting) {
          await this.#history(session, this.#onConnection(error.generation)).catch(() => []);
          this.#errors.delete(session.id);
          this.#retryAt.set(session.id, this.deps.now() + 5_000);
          if (!this.#closed) this.deps.viewChanged();
          continue;
        }
        const message = t('codex.unavailable.error', { why: String(error) });
        if (this.#errors.get(session.id) !== message) this.deps.log(message, 'warn');
        this.#errors.set(session.id, message);
      }
      this.#retryAt.set(session.id, this.deps.now() + 5_000);
      if (!this.#closed) this.deps.viewChanged();
    }
  }

  /** Whether a reply of the session may be held back: its thread is not followed under its current subscription yet, or live items wait for its history. */
  pending(session: Session): boolean {
    return this.supports(session) && session.nativeSessionId !== null && (this.#followed.get(session.id) !== this.#revision(session) || (this.#buffered.get(session.id)?.length ?? 0) > 0);
  }

  /** Follows the session's thread and imports its history and the live items held for it now, as a poll does, so its last reply is stored. */
  async catchUp(session: Session): Promise<void> {
    if (!this.pending(session)) return;
    try {
      await this.deps.runner.follow(session);
    } catch (error) {
      if (!(error instanceof CodexRestarting)) throw error;
      // Read where the turn ran: the next daemon lists no turn until the thread is joined there, which a daemon that exits meanwhile leaves to do.
      const same = this.#onConnection(error.generation);
      if (await this.#history(session, same).then(() => true, (failed: unknown) => { if (same() === null) throw failed; return false; })) return;
      if (this.#closed) return;
      return this.catchUp(session);
    }
    if (this.#closed) return;
    await this.#history(session);
    if (this.#closed) return;
    this.#followed.set(session.id, this.#revision(session));
    for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
    this.#buffered.delete(session.id);
  }

  readEnded(session: Session): void {
    if (session.state !== 'ended' || session.nativeSessionId === null) return;
    void this.#checkGone(session);
    if (this.#followed.get(session.id) === `ended:${this.#revision(session)}`) return;
    this.#log(session);
    this.#followed.set(session.id, `ended:${this.#revision(session)}`);
    void this.#history(session).then(() => {
      for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
      this.#buffered.delete(session.id);
    }).catch(error => { this.#followed.delete(session.id); if (!threadGone(error) && !threadUnknown(error)) this.deps.log(`Codex history unavailable: ${String(error)}`, 'warn'); });
  }

  /** Refuses a request once the connection is another than `generation`. */
  #onConnection(generation: number): () => string | null {
    return () => (this.deps.appServer.generation === generation ? null : t('codex.replaced.error'));
  }

  async #history(session: Session, check?: () => string | null): Promise<Json[]> {
    const turns = await this.deps.runner.history(session.nativeSessionId!, check);
    if (this.#closed) return turns;
    const read = historyItems(turns);
    const pruned = this.deps.store.conversations.prunedEntries(session.id, read.map(({ item }) => String(item['id'])));
    for (const [nth, { item, at }] of read.entries()) {
      // Retention deleted it, so it is not new; a message the server sent is still confirmed by its line.
      if (nth < pruned && (typeof item['clientId'] !== 'string' || this.deps.store.conversations.message(item['clientId']) === null)) continue;
      if (item['type'] === 'contextCompaction') {
        const next = read.slice(nth + 1).find(({ item: later }) => later['type'] === 'userMessage' || later['type'] === 'agentMessage');
        // One with a later entry already stored was read before Volant Code noted compactions; its note would follow that entry.
        if (next !== undefined && this.deps.store.conversations.hasTranscriptEntry(session.id, String(next.item['id']))) continue;
      }
      this.#item(session, item, at);
    }
    await this.deps.runner.restoreInstructions(session, turns);
    return turns;
  }

  /** Tracks a tool item's start and end for the turn row. */
  #track(session: Session, method: string, item: Json): void {
    if (typeof item['id'] !== 'string') return;
    const launch = session.launchId ?? null;
    let running = this.#running.get(session.id);

    if (running?.launch !== launch) {
      running = { launch, calls: new Map() };
      this.#running.set(session.id, running);
    }
    const label = method === 'item/started' ? codexToolLabel(item) : null;

    if (label !== null) running.calls.set(item['id'], label);
    else if (!running.calls.delete(item['id'])) return;
    this.deps.viewChanged(session.id);
  }

  #item(session: Session, item: Json, at: number): void {
    if (typeof item['id'] !== 'string') return;
    const read = recordItem(item, at || this.deps.now());
    if (read?.type === 'message') {
      this.#log(session).message(read.nativeId, read.text, read.at, typeof item['clientId'] === 'string' ? item['clientId'] : null);
    } else if (read?.type === 'reply') {
      this.#log(session).reply(read.nativeId, read.text, read.at, read.aside);
    } else if (item['type'] === 'contextCompaction') {
      this.#log(session).note(t('codex.compacted.note'), null, `${session.id}-${item['id']}`);
    }
  }

  /** Adds a delta to the reply it belongs to; one whose start this connection did not hear shows once it is whole. */
  #delta(params: Json): void {
    const writing = this.#writing.get(String(params['itemId']));
    if (writing === undefined || typeof params['delta'] !== 'string') return;
    writing.text += params['delta'];
    writing.timer ??= setTimeout(() => {
      writing.timer = null;
      this.#showPart(writing);
    }, PARTIAL_MS);
  }

  /** Shows a reply's text so far, first only once its thread is followed, so it never comes before the history. */
  #showPart(writing: { session: Session; item: Json; text: string; at: number; shown: boolean }): void {
    if (writing.text.trim() === '' || (!writing.shown && this.#followed.get(writing.session.id) !== this.#revision(writing.session))) return;
    this.#log(writing.session).reply(String(writing.item['id']), writing.text, writing.at, writing.item['phase'] === 'commentary', true);
    writing.shown = true;
  }

  /** Ends the replies of the sessions `of` names that Codex will not finish here: it sends no `item/completed` for one an interrupt cut off. */
  #settleReplies(of: (session: Session) => boolean): void {
    for (const [id, writing] of this.#writing) {
      if (!of(writing.session)) continue;
      this.#writing.delete(id);
      if (writing.timer !== null) {
        clearTimeout(writing.timer);
        this.#showPart(writing);
      }
      if (writing.shown) this.#log(writing.session).settle(id);
    }
  }

  #event(event: Json): void {
    // Read before the session lookup, since Codex sends many a second.
    if (event['method'] === 'item/agentMessage/delta') {
      this.#delta(object(event['params']));
      return;
    }
    if (!['item/started', 'item/completed', 'serverRequest/resolved', 'turn/completed', 'thread/settings/updated', 'error', 'warning', 'guardianWarning', 'mcpServer/startupStatus/updated', 'model/rerouted'].includes(String(event['method'])) && event['id'] === undefined) return;
    const params = object(event['params']);
    const session = typeof params['threadId'] === 'string' ? this.deps.sessionByNativeId(params['threadId']) : null;
    if (session === null || !this.supports(session) || session.state === 'ended') {
      // A request of no session's thread, as one with no thread or a sub-agent's, is never answered: the daemon is shared, and another client,
      // such as the session's terminal, may answer it, which a refusal from Volant Code could beat. An ended session's is left for the daemon
      // to replay once a resume rejoins its thread.
      const unshown = `${String(event['method'])} ${String(params['threadId'] ?? t('codex.noThread.error'))}`;
      if (session === null && event['id'] !== undefined && !this.#unshown.has(unshown)) {
        this.#unshown.add(unshown);
        this.deps.log(`Codex ${detectedVersion('codex') ?? '(version unknown)'} sent request ${String(event['method'])} for ${typeof params['threadId'] === 'string' ? `thread ${params['threadId']}` : 'no thread'}, which no session shows; Volant Code leaves it to Codex's other clients`, 'warn');
      }
      return;
    }
    // A retry gets one note per turn; an error that ends the turn fails it through turn/completed.
    if (event['method'] === 'error') {
      const message = object(params['error'])['message'];
      if (params['willRetry'] === true) {
        this.#retries(session);
        this.#log(session).note(redactCredentials(t('codex.retrying.note', { why: typeof message === 'string' ? message : t('codex.anError.label') })).slice(0, NOTE_CHARS), null, `${session.id}-retry-${String(params['turnId'])}`);
      }
      return;
    }
    // A warning is noted once per launch; an approval Codex's automatic review gave is not a warning, so it leaves no note.
    if ((event['method'] === 'warning' || event['method'] === 'guardianWarning') && typeof params['message'] === 'string') {
      if (event['method'] === 'guardianWarning' && AUTO_APPROVED.test(params['message'])) return;
      if (event['method'] === 'warning' && params['message'].startsWith(HTTPS_FALLBACK)) this.#retries(session);
      this.#log(session).note(redactCredentials(t('codex.warns.note', { text: params['message'] })).slice(0, NOTE_CHARS), null, `${session.id}-${session.launchId ?? ''}-${createHash('sha256').update(params['message']).digest('hex').slice(0, 16)}`);
      return;
    }
    // Only the chip names the model: Codex's own warning follows in the conversation (operator decision 2026-12-28).
    if (event['method'] === 'model/rerouted') {
      this.#rerouted.set(session.id, { launch: session.launchId ?? null, model: String(params['toModel']) });
      this.deps.viewChanged();
      return;
    }
    // Codex starts a thread's servers more than once in a launch. Its error text is left out, since it can hold a server's URL with a credential.
    if (event['method'] === 'mcpServer/startupStatus/updated') {
      const server = String(params['name']);
      if (params['status'] === 'failed') this.#log(session).note(t(params['failureReason'] === 'reauthenticationRequired' ? 'codex.mcpSignIn.note' : 'codex.mcpNotStarted.note', { server }), null, `${session.id}-${session.launchId ?? ''}-mcp-${server}`);
      return;
    }
    if (event['method'] === 'thread/settings/updated') {
      const settings = threadSettings(object(params['threadSettings']));
      this.#current.set(session.id, { ...settings, launch: session.launchId });
      this.#settingsChanged(session, settings);
      return;
    }
    // Any item of the model's shows that it answers again, such as a tool call without text.
    if (((event['method'] === 'item/started' && object(params['item'])['type'] !== 'userMessage') || event['method'] === 'turn/completed') && this.#retrying.delete(session.id)) this.deps.viewChanged();
    if (event['method'] === 'item/started' || event['method'] === 'item/completed') this.#track(session, event['method'], object(params['item']));
    if (event['method'] === 'item/started' && object(params['item'])['type'] === 'agentMessage') {
      const item = object(params['item']);
      this.#writing.set(String(item['id']), { session, item, text: '', at: this.deps.now(), shown: false, timer: null });
    }
    if (event['method'] === 'item/started' && object(params['item'])['type'] === 'fileChange') {
      const item = object(params['item']);
      this.#fileChanges.set(`${session.id}:${String(item['id'])}`, { sessionId: session.id, launch: session.launchId ?? null, connection: this.deps.appServer.connection, turnId: String(params['turnId']), item });
    }
    if (event['method'] === 'turn/completed') {
      const turnId = String(object(params['turn'])['id']);

      for (const [key, change] of this.#fileChanges) if (change.sessionId === session.id && change.turnId === turnId) this.#fileChanges.delete(key);
      const rerouted = this.#rerouted.delete(session.id);
      if (this.#running.delete(session.id) || rerouted) this.deps.viewChanged();
      this.#settleReplies((one) => one.id === session.id);
      this.#uncertainChecks.delete(session.id);
      this.#interrupts.get(`${String(params['threadId'])} ${String(object(params['turn'])['id'])}`)?.();
      const stop = this.#stopping.get(session.id);

      // The turn a Deny and stop canceled has ended: held messages may go as the next turn.
      if (stop !== undefined && stop.threadId === params['threadId'] && stop.turnId === String(object(params['turn'])['id'])) {
        this.#stopping.delete(session.id);
        this.deps.viewChanged();
      }
    }
    if (event['method'] === 'item/completed') {
      const item = object(params['item']);
      this.#fileChanges.delete(`${session.id}:${String(item['id'])}`);
      clearTimeout(this.#writing.get(String(item['id']))?.timer ?? undefined);
      this.#writing.delete(String(item['id']));
      // Only the messages, replies and compactions `#item` writes wait for the history, not a file change's diffs.
      if (this.#followed.get(session.id) !== this.#revision(session)) {
        if (item['type'] === 'userMessage' || item['type'] === 'agentMessage' || item['type'] === 'contextCompaction') this.#buffered.set(session.id, [...(this.#buffered.get(session.id) ?? []), item]);
      }
      else this.#item(session, item, this.deps.now());
    }
    if (event['method'] === 'serverRequest/resolved') {
      this.#resolved(session, params['requestId']);
      this.deps.viewChanged();
    }
    if (event['id'] !== undefined && typeof event['method'] === 'string' && (typeof event['id'] === 'string' || typeof event['id'] === 'number')) {
      const connection = this.deps.appServer.connection;
      const id = `${connection}:${event['id']}`;
      const method = event['method'];

      if (method === COMMAND || method === FILE_CHANGE) {
        this.#approval(session, id, event['id'], method, params);
        return;
      }

      const question = method === 'item/tool/requestUserInput';
      const questions = Array.isArray(params['questions']) ? params['questions'].map(object).map(q => ({ id: String(q['id']), question: String(q['question'] ?? q['header'] ?? ''), options: Array.isArray(q['options']) ? q['options'].map(o => String(object(o)['label'] ?? '')) : [], ...(q['isSecret'] === true ? { secret: true } : {}) })) : [];
      // Any other request, `item/permissions/requestApproval` too, shows what it asks and is answered in the terminal.
      const title = method === 'mcpServer/elicitation/request' ? elicitationTitle(params) : [String(params['reason'] ?? (question ? t('codex.hasQuestion.note') : t('codex.needsPermission.note'))), params['permissions'] === undefined ? '' : JSON.stringify(params['permissions'])].filter(Boolean).join('\n\n');
      // Codex reports the thread waiting on an approval for these too, and this card is that wait's.
      if (!question) this.#seen.set(session.id, connection);
      this.#requests.set(id, { sessionId: session.id, connection, nativeId: event['id'], view: { shape: 'request', id, kind: question ? 'question' : 'unsupported', title, questions, decisions: [] } });
      this.deps.viewChanged();
    }
  }

  /** A command or file change approval as its card. */
  #approval(session: Session, id: string, nativeId: string | number, method: string, params: Json): void {
    const connection = this.deps.appServer.connection;
    // Every entry keeps an ID of its own, an object one too, since two can share a kind; only those Volant Code offers show. A list that is
    // present but not a list offers nothing.
    const listed = params['availableDecisions'];
    const available: unknown[] = listed === undefined || listed === null ? [...(FALLBACK.get(method) ?? [])] : Array.isArray(listed) ? listed : [];
    const entries = new Map(available.map((entry, index) => [`d${index}`, entry] as const));
    const decisions = [...entries].flatMap(([decision, entry]) => { const offered = approvalDecision(method, entry); return offered === null ? [] : [{ id: decision, ...offered }]; });
    const command = method === COMMAND;
    const actions = Array.isArray(params['commandActions']) ? params['commandActions'].map(object).flatMap(action => (typeof action['command'] === 'string' ? [action['command']] : [])) : [];
    const started = this.#fileChanges.get(`${session.id}:${String(params['itemId'])}`);
    // Only the item this launch started in the approval's turn on this connection, never an earlier launch's of the same ID.
    const file = started !== undefined && started.connection === connection && started.launch === (session.launchId ?? null) && started.turnId === String(params['turnId']) ? started.item : undefined;
    const changes = Array.isArray(file?.['changes']) ? file['changes'].map(object) : [];
    const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
    const card: PermissionRequest = {
      id,
      tool: command ? 'Shell' : 'Edit',
      summary: command ? (actions.length > 0 ? actions.join('; ') : (text(params['command']) ?? t('codex.aCommand.label'))) : changes.map(change => String(change['path'] ?? '')).filter(Boolean).join(', ') || t('codex.files.label'),
      detail: command ? [text(params['command']), text(params['cwd']) === null ? null : t('codex.inFolder.label', { folder: String(params['cwd']) })].filter(Boolean).join('\n') || null : changes.map(change => `${String(change['path'] ?? '')}\n${String(change['diff'] ?? '')}`).join('\n\n') || null,
      asker: { kind: 'main' },
      why: text(params['reason']),
      since: this.deps.now(),
      expires: null,
      decisions,
      // Choices left out, `decline` aside, which Codex's terminal shows as its No.
      more: [...entries.values()].some(entry => entry !== 'decline' && approvalDecision(method, entry) === null),
      notNow: decisions.length === 0 ? t('codex.cannotAnswer.note') : null,
    };
    const approval: Approval = { sessionId: session.id, launch: session.launchId ?? null, connection, nativeId, method, params, entries, card, claimed: false, answered: false, ended: false };

    this.#seen.set(session.id, connection);
    this.#approvals.set(id, approval);
    this.deps.viewChanged();
  }

  /** Codex says a request is settled: a question leaves; an approval this server did not answer ended in another client. */
  #resolved(session: Session, nativeId: unknown): void {
    const connection = this.deps.appServer.connection;

    for (const [id, request] of this.#requests) if (request.sessionId === session.id && request.nativeId === nativeId && request.connection === connection) this.#requests.delete(id);

    for (const approval of this.#approvals.values()) {
      // An answer being sent is settled by its send's outcome; this server's own answer was noted where it was sent.
      if (approval.sessionId !== session.id || approval.nativeId !== nativeId || approval.connection !== connection || approval.claimed) continue;
      if (approval.answered) this.#approvals.delete(approval.card.id);
      else this.#end(approval, { how: 'answered-elsewhere', where: t('codex.otherClient.label') });
    }
  }

  /** Forgets an approval and reports its end once. */
  #end(approval: Approval, end: PermissionEnd): void {
    this.#approvals.delete(approval.card.id);
    this.#report(approval, end);
  }

  /** Reports an approval's end once, for the conversation's note and to release held messages. */
  #report(approval: Approval, end: PermissionEnd): void {
    if (approval.ended) return;
    approval.ended = true;
    if (!this.#closed) this.deps.permissionEnded?.(approval.sessionId, approval.card, end);
  }

  /**
   * The connection was lost: its approvals can no longer be answered, one being answered once its outcome is known, and a Deny and stop's turn
   * is settled by a read of the thread.
   */
  #lost(): void {
    for (const approval of [...this.#approvals.values()]) {
      if (approval.claimed) continue;
      if (approval.answered) this.#approvals.delete(approval.card.id);
      else this.#end(approval, { how: 'gone', why: t('codex.lost.error') });
    }

    // The new connection starts each file change again with its approval; a call running on the lost one is not heard to end.
    this.#fileChanges.clear();
    this.#running.clear();
    this.#rerouted.clear();
    this.#retrying.clear();
    this.#settleReplies(() => true);
    if (!this.#closed) this.deps.viewChanged();
  }

  /** Ends the approvals of a launch that no longer runs: one whose session ended or runs another launch now. */
  #sweep(active: readonly Session[]): void {
    for (const [sessionId, launch] of this.#retrying) {
      const session = active.find(one => one.id === sessionId) ?? this.deps.store.sessions.session(sessionId);

      if (session === null || session.state === 'ended' || (session.launchId ?? null) !== launch) this.#retrying.delete(sessionId);
    }
    for (const [sessionId, running] of this.#running) {
      const session = active.find(one => one.id === sessionId) ?? this.deps.store.sessions.session(sessionId);

      if (session === null || session.state === 'ended' || (session.launchId ?? null) !== running.launch) this.#running.delete(sessionId);
    }
    this.#settleReplies((writer) => {
      const session = active.find(one => one.id === writer.id) ?? this.deps.store.sessions.session(writer.id);

      return session === null || session.state === 'ended' || session.launchId !== writer.launchId;
    });
    for (const [key, change] of this.#fileChanges) {
      const session = active.find(one => one.id === change.sessionId) ?? this.deps.store.sessions.session(change.sessionId);

      if (session === null || session.state === 'ended' || (session.launchId ?? null) !== change.launch) this.#fileChanges.delete(key);
    }
    for (const approval of [...this.#approvals.values()]) {
      const session = active.find(one => one.id === approval.sessionId) ?? this.deps.store.sessions.session(approval.sessionId);

      if (approval.claimed || (session !== null && session.state !== 'ended' && (session.launchId ?? null) === approval.launch)) continue;
      if (approval.answered) this.#approvals.delete(approval.card.id);
      else this.#end(approval, { how: 'gone', why: session === null || session.state === 'ended' ? t('session.ended.error') : t('harness.launchedAgain.note') });
    }
  }

  /**
   * The session's open approvals of its launch and the current connection; with none, while the session waits on an approval that came on no
   * current connection, as after a lost connection or when this server started, one uncertain card under an ID stable for that wait.
   */
  #open(session: Session): PermissionRequest[] {
    const connection = this.deps.appServer.connection;

    if (session.state === 'ended') return [];
    const open = [...this.#approvals.values()].filter(approval => approval.sessionId === session.id && approval.launch === (session.launchId ?? null) && approval.connection === connection && !approval.answered).map(approval => approval.card);
    const unseen = session.state === 'waiting' && session.stateDetail === PERMISSION_PROMPT && (connection === '' || this.#seen.get(session.id) !== connection);

    return open.length === 0 && unseen
      ? [{ id: `unseen:${session.launchId ?? ''}:${session.stateAt}`, tool: 'Approval', summary: t('codex.unseenApproval.label'), detail: null, asker: { kind: 'main' }, why: null, since: session.stateAt, expires: null, decisions: [], more: false, notNow: t('codex.unseen.note') }]
      : open;
  }

  /** What holds the session's messages: an open approval, else a Deny and stop whose turn has not ended (design §7). */
  #blocker(session: Session): { requestId: string } | null {
    const open = this.#open(session)[0];

    if (open !== undefined) return { requestId: open.id };
    const stop = this.#stopping.get(session.id);

    if (stop === undefined) return null;
    if ((session.launchId ?? null) !== stop.launch || session.state === 'ended') {
      this.#stopping.delete(session.id);
      return null;
    }

    // The turn's end may have come while no connection heard it: a read of the thread settles it, at most every `STOP_READ_MS`.
    if (stop.connection !== this.deps.appServer.connection && !stop.reading && this.deps.now() - stop.readAt >= STOP_READ_MS) void this.#readStop(session.id, stop);
    return { requestId: stop.requestId };
  }

  async #readStop(sessionId: string, stop: Stop): Promise<void> {
    stop.reading = true;
    stop.readAt = this.deps.now();

    try {
      const outcome = turnOutcome(await this.deps.runner.history(stop.threadId), stop.turnId);

      // Its live `turn/completed`, or a send that failed, settled it while the thread was read.
      if (this.#stopping.get(sessionId) !== stop) return;

      // Only the canceled turn's own end releases the hold: another client's turn running since says nothing of it, and a read without it
      // leaves its end unknown, so the hold stays and the thread is read again.
      if (outcome === 'ended') {
        this.#stopping.delete(sessionId);
        this.deps.viewChanged();
      } else if (outcome === 'unknown' && stop.unknown !== true) {
        stop.unknown = true;
        this.deps.log(`session ${sessionId}: Codex did not confirm that the turn ended after "Deny and stop"; messages stay queued`, 'warn');
      }
    } catch (error) {
      this.deps.log(`session ${sessionId}: could not read its thread after "Deny and stop": ${String(error)}`, 'warn');
    } finally {
      stop.reading = false;
    }
  }

  /**
   * Sends the operator's answer to an approval (design §6.1), under the server's reservation: checked against its card, claimed while it is sent,
   * and settled by its outcome. Sent, it is answered; not sent, it is open again, unless the connection was lost meanwhile (gone); unknown, it is
   * unanswerable until Codex's own evidence ends it. A Deny and stop holds
   * messages from before it is sent until its turn has ended, so a completion read during the send is never missed.
   */
  async #answerApproval(session: Session, id: string, answer: PermissionAnswer, from: string, guard: AnswerGuard): Promise<void> {
    const approval = this.#approvals.get(id);

    if (approval === undefined || approval.sessionId !== session.id || approval.launch !== (session.launchId ?? null) || approval.connection !== this.deps.appServer.connection) throw new Error(t('conversation.answer.promptChanged.error'));
    if (approval.claimed || approval.answered) throw new Error(t('harness.alreadyAnswered.error'));
    const refusal = answerRefusal(approval.card, answer) ?? guard.check();

    if (refusal !== null) throw new Error(refusal);
    const decision = approval.card.decisions.find(one => one.id === answer.decision)!;
    const entry = approval.entries.get(answer.decision);
    const threadId = approval.params['threadId'];
    const turnId = approval.params['turnId'];
    const stop: Stop | null = entry === 'cancel' && typeof threadId === 'string' && typeof turnId === 'string' ? { requestId: id, threadId, turnId, launch: approval.launch, connection: approval.connection, readAt: Number.NEGATIVE_INFINITY, reading: false } : null;

    approval.claimed = true;
    if (stop !== null) this.#stopping.set(session.id, stop);
    this.deps.viewChanged();

    try {
      await this.deps.appServer.respond(approval.nativeId, { decision: entry });
    } catch (error) {
      const unsent = error instanceof AppServerError && (error.refused || error.notSent);

      approval.claimed = false;
      if (unsent && this.#stopping.get(session.id) === stop) this.#stopping.delete(session.id);
      if (approval.connection !== this.deps.appServer.connection) this.#end(approval, { how: 'gone', why: t('codex.lost.error') });
      else if (!unsent) approval.card = { ...approval.card, decisions: [], notNow: t('codex.answerUnknown.error') };
      this.deps.viewChanged();
      throw error;
    }

    approval.claimed = false;
    approval.answered = true;
    // Kept until its resolved notice, which then ends nothing; after a lost connection none comes.
    if (approval.connection !== this.deps.appServer.connection) this.#approvals.delete(id);
    this.#report(approval, { how: 'answered', kind: decision.kind, from });
    this.deps.viewChanged();
  }

  async answer(session: Session, id: string, answer: unknown): Promise<void> {
    // A page of an older build answers an approval as a request; this build answers it only through its permission card.
    if (this.#approvals.has(id) || [...this.#approvals.values()].some(approval => approval.sessionId === session.id && id.endsWith(`:${String(approval.nativeId)}`))) throw new Error(t('session.reloadToAnswer.error'));
    const request = this.#requests.get(id);
    if (request === undefined || request.sessionId !== session.id || request.connection !== this.deps.appServer.connection) throw new Error(t('codex.requestGone.error'));
    if (request.view.kind === 'question') {
      const answers = object(answer);
      if (request.view.questions.some(q => typeof answers[q.id] !== 'string' || String(answers[q.id]).trim() === '')) throw new Error(t('codex.answerAll.error'));
      await this.deps.appServer.respond(request.nativeId, { answers: Object.fromEntries(request.view.questions.map(q => [q.id, { answers: [answers[q.id]] }])) });
    } else throw new Error(t('codex.answerInTerminal.error'));
    this.#requests.delete(id);
  }

  /**
   * Ends the thread's running turn with `turn/interrupt`, as its stop does, holding the session's input like an answer; resolves once Codex reports
   * that turn completed, or with why not. The waiter for that turn is set before the request, so its completion is never missed; past
   * `INTERRUPT_MS` its outcome is unknown, and it is never sent again.
   */
  async interrupt(session: Session, guard: ResolveGuard): Promise<string | null> {
    let reservation: Awaited<ReturnType<ResolveGuard['reserve']>>;
    try { reservation = await guard.reserve(); } catch (error) { return String(error); }
    if ('refused' in reservation) return reservation.refused;
    try {
      const why = (reservation.current() ? null : t('harness.superseded.error')) ?? guard.check();
      if (why !== null) return why;
      const threadId = session.nativeSessionId;
      if (threadId === null) return t('codex.noThreadYet.error');
      const active = (await this.deps.runner.history(threadId)).filter((turn) => turn['status'] === 'inProgress');
      if (active.length === 0) return t('session.noTurnRuns.error');
      const ended = active.map((turn) => new Promise<void>((resolve) => this.#interrupts.set(`${threadId} ${String(turn['id'])}`, resolve)));
      try {
        for (const turn of active) await this.deps.appServer.request('turn/interrupt', { threadId, turnId: turn['id'] }, () => (reservation.current() ? null : t('harness.superseded.error')) ?? guard.check());
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(t('codex.interruptSlow.error', { seconds: String(INTERRUPT_MS / 1000) })), INTERRUPT_MS); });
        const answer = await Promise.race([Promise.all(ended).then(() => null), late]);
        clearTimeout(timer);
        return answer;
      } finally {
        for (const turn of active) this.#interrupts.delete(`${threadId} ${String(turn['id'])}`);
      }
    } catch (error) {
      return t('codex.interruptFailed.error', { why: String(error) });
    } finally { reservation.release(); }
  }

  send(session: Session, message: ConversationMessage, text: string, done: (outcome: DeliveryOutcome) => void, guard: SendGuard): void {
    void (async () => {
      // The session's lane, after a Stop, release or resume admitted before the message, until its outcome.
      let reservation: Awaited<ReturnType<SendGuard['reserve']>>;
      try { reservation = await guard.reserve(); } catch (error) { done({ delivery: 'not-sent', error: String(error) }); return; }
      if ('refused' in reservation) { done({ delivery: 'not-sent', error: reservation.refused }); return; }
      const held = reservation;
      // Checked again at dispatch, after any wait for the connection, in which the session can stop or relaunch, or a Stop take the lane.
      const refused = (): string | null => (held.current() ? null : t('harness.superseded.error')) ?? guard.check() ?? (this.deps.store.sessions.session(session.id)?.releasing ? t('codex.releasing.error') : null);
      // An open approval, or a turn its Deny and stop canceled that has not ended, holds the message, checked again at each dispatch.
      const holding: { hold: MessageHold | null } = { hold: null };
      const check = (): string | null => refused() ?? ((holding.hold = guard.blocked?.() ?? null) === null ? null : t('codex.held.note'));
      try {
        const why = check();
        if (holding.hold !== null) { done({ delivery: 'held', hold: holding.hold }); return; }
        if (why !== null) { done({ delivery: 'not-sent', error: why }); return; }
        if (guard.command === true && text.trim() === '/compact') {
          await this.deps.runner.configure(session, check);
          await this.deps.appServer.request('thread/compact/start', { threadId: session.nativeSessionId }, check);
          this.deps.store.conversations.updateMessage(message.id, { provisional: false });
          done({ delivery: 'sent' }); return;
        }
        const attachments: Json[] = [];
        if (guard.command === true && text.startsWith('/')) {
          const name = /^\/([^\s]+)/.exec(text)?.[1] ?? '';
          // A resumed session's first poll may not have listed its skills yet, so the list loads before the name is resolved.
          if (!this.#skillPaths.has(session.id)) {
            try { await this.#skills(session); } catch (error) { done({ delivery: 'not-sent', error: t('codex.skillsUnread.error', { command: name, why: String(error) }) }); return; }
            const late = check();
            if (holding.hold !== null) { done({ delivery: 'held', hold: holding.hold }); return; }
            if (late !== null) { done({ delivery: 'not-sent', error: late }); return; }
          }
          const path = this.#skillPaths.get(session.id)?.get(name);
          if (path === undefined) { done({ delivery: 'not-sent', error: t('codex.noCommand.error', { command: name }) }); return; }
          attachments.push({ type: 'skill', name, path });
          text = `$${text.slice(1)}`;
        }
        this.deps.store.conversations.updateMessage(message.id, { pastedAt: this.deps.now() });
        // The operator's switch goes with this message's turn. The thread is the one stored now, as a message sent while the session started was
        // given it before its thread ID was known.
        const current = this.deps.store.sessions.session(session.id) ?? session;
        if (current.nativeSessionId === null) { done({ delivery: 'not-sent', error: t('codex.notStarted.error') }); return; }
        // Codex takes no null effort (M193).
        if (guard.switch?.effort === null) { done({ delivery: 'not-sent', error: t('codex.cannotClearEffort.error') }); return; }
        await this.deps.runner.send(current.nativeSessionId, message.id, text, attachments, undefined, check, ...(guard.switch === undefined ? [] : [turnOverrides(guard.switch)]));
        if (guard.switch !== undefined) {
          this.deps.modelSwitched?.(session.id, current.launchId ?? null, guard.switch, null);
          this.deps.viewChanged();
        }
        done({ delivery: 'sent' });
      } catch (error) {
        if (holding.hold !== null && error instanceof AppServerError && error.notSent) {
          this.deps.store.conversations.updateMessage(message.id, { pastedAt: null });
          done({ delivery: 'held', hold: holding.hold }); return;
        }
        if (error instanceof AppServerError && (error.refused || error.notSent)) { done({ delivery: 'not-sent', error: error.message }); return; }
        await this.#settle(message, done);
      } finally { held.release(); }
    })();
  }

  resolve(message: ConversationMessage, _text: string, done: (outcome: DeliveryOutcome) => void, _guard: ResolveGuard): void {
    if (message.pastedAt === null && message.delivery !== 'uncertain') { done({ delivery: 'not-sent', error: t('codex.restartedUnsent.error') }); return; }
    void this.#settle(message, done);
  }
  async #settle(message: ConversationMessage, done: (outcome: DeliveryOutcome) => void): Promise<void> {
    const session = this.deps.store.sessions.session(message.sessionId);
    try {
      if (session !== null && session.nativeSessionId !== null) {
        await this.#history(session);
        if (this.deps.store.conversations.message(message.id)?.delivery === 'sent') { done({ delivery: 'sent' }); return; }
      }
    } catch (error) { this.deps.log(`Codex delivery check failed: ${String(error)}`, 'warn'); }
    done({ delivery: 'uncertain', error: t('codex.deliveryUnknown.error') });
  }

  async #skills(session: Session): Promise<void> {
    const result = await this.deps.appServer.request('skills/list', { cwds: [session.cwd] });
    const skills = Array.isArray(result['data']) ? result['data'].flatMap(entry => Array.isArray(object(entry)['skills']) ? (object(entry)['skills'] as unknown[]).map(object) : []) : [];
    this.#skillPaths.set(session.id, new Map(skills.filter(s => s['enabled'] === true && typeof s['name'] === 'string' && typeof s['path'] === 'string').map(s => [String(s['name']), String(s['path'])])));
    this.#commands.set(session.id, [{ name: 'compact', description: t('codex.compact.help') }, ...skills.filter(s => s['enabled'] === true && typeof s['name'] === 'string').map(s => ({ name: String(s['name']), description: String(s['description'] ?? '') }))]);
  }
}
