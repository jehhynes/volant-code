import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Session } from '@volant/domain/model';
import type { ConversationAdapter, ConversationPorts, ConversationSink, DeliveryOutcome, ResolveGuard, SendGuard } from '@volant/domain/contract/conversation';
import type { MessageHold } from '@volant/domain/contract/permission';
import type { ContextParts, ContextView, NativeRequest, ProviderContextDetails, SlashCommand } from '@volant/shared/routes/sessionRoutes';
import { SUPERSEDED } from '@volant/domain/providers/sessionWrites';
import { AppServerError, object } from '../app-server/appServer.js';
import type { AppServer, Json } from '../app-server/appServer.js';
import { ROLLOUT_WAIT_MS, items, notMaterialized, rolloutEmpty } from '../app-server/appServerRunner.js';
import type { AppServerRunner } from '../app-server/appServerRunner.js';
import { settingsDifferences, threadSettings } from '../app-server/threadSettings.js';
import type { ThreadSettings } from '../app-server/threadSettings.js';
import { isThread } from '../view.js';

/** How long an interrupt waits for Codex to report its turn completed. */
export const INTERRUPT_MS = 30_000;
/** Why a dispatch was refused for a hold; the message goes back to the server's queue, never shown as an error. */
const HELD = 'A permission request holds this message.';
const UNKNOWN = 'Codex did not confirm delivery. Volant Code will check its history; check the terminal before resending.';
/**
 * The decisions Volant Code offers on an approval, by its method and the `availableDecisions` entry, a decision's name, with their labels; Codex
 * sends no `availableDecisions` on a file change, which gets these in this order. `decline` is never offered: Codex's own refusal is `cancel`, which
 * also ends the turn. The object entry `acceptWithExecpolicyAmendment` saves a prefix rule where Codex keeps its rules, a place not measured yet, so
 * it is not offered either.
 */
const DECISIONS = new Map<string, ReadonlyMap<string, string>>([
  ['item/commandExecution/requestApproval', new Map([['accept', 'Allow once'], ['cancel', 'Deny and stop']])],
  ['item/fileChange/requestApproval', new Map([['accept', 'Allow once'], ['acceptForSession', 'Allow these files for this session'], ['cancel', 'Deny and stop']])],
]);

export interface CodexConversationDeps {
  appServer: AppServer;
  runner: AppServerRunner;
  store: { sessions: ConversationPorts['store']['sessions']; conversations: Pick<ConversationPorts['store']['conversations'], 'openMessages' | 'updateMessage' | 'message'> };
  /** The latest Codex session with the thread ID, so an event never reaches another provider's session with the same native ID. */
  sessionByNativeId(threadId: string): Session | null;
  /** Where the session's conversation items go; asked once per session. */
  sink(session: Session): ConversationSink;
  now(): number;
  log(line: string, level?: LogLevel): void;
  viewChanged(): void;
  providerTitle?(workItemId: number, title: string, origin: 'provider-manual' | 'provider-auto'): void;
}

/** Codex history and structured events, with message confirmation by client ID. No terminal or transcript parsing. */
export class CodexConversationAdapter implements ConversationAdapter {
  #logs = new Map<string, ConversationSink>();
  #followed = new Map<string, string>();
  /** Open requests by ID; `entries` holds each `availableDecisions` entry by its ID, and an offered one is sent back unchanged as the answer. */
  #requests = new Map<string, { sessionId: string; generation: number; nativeId: string | number; method: string; params: Json; entries: Map<string, unknown>; view: NativeRequest }>();
  #commands = new Map<string, SlashCommand[]>();
  #skillPaths = new Map<string, Map<string, string>>();
  #retryAt = new Map<string, number>();
  #errors = new Map<string, string>();
  /** When a read of each session's thread was first refused because Codex had not written its rollout yet. */
  #rolloutWait = new Map<string, number>();
  #buffered = new Map<string, Json[]>();
  #uncertainChecks = new Map<string, number>();
  #toolItems = new Map<string, Json>();
  /** Each thread's context size from its latest `thread/tokenUsage/updated`, by session; unknown until the first after the server started. */
  #contexts = new Map<string, ContextView>();
  /** Each thread's latest request's tokens by kind, from the same notification, by session. */
  #parts = new Map<string, ContextParts>();
  /** The model and effort of each thread's latest `thread/settings/updated`, by session. */
  #current = new Map<string, ThreadSettings>();
  /** The first model seen in a thread's `thread/settings/updated`, and the differences last noted, by session. */
  #settings = new Map<string, { model: string | null; noted: string }>();
  /** Interrupts waiting for their turn's `turn/completed`, by thread and turn ID. */
  #interrupts = new Map<string, () => void>();
  readonly #unlisten: () => void;
  #closed = false;

  constructor(private readonly deps: CodexConversationDeps) {
    this.#unlisten = deps.appServer.listen(event => this.#event(event));
  }
  supports(session: Session): boolean { return isThread(session); }
  cannotSend(session: Session): string | null { return this.#errors.get(session.id) ?? null; }
  close(): void { this.#closed = true; this.#unlisten(); this.#logs.clear(); this.#requests.clear(); }
  commands(session: Session): SlashCommand[] { return this.#commands.get(session.id) ?? []; }
  /** A dictated message goes to Codex as written, through the app-server rather than typed into a terminal. */
  pasteText(text: string): string { return text; }
  context(session: Session): ContextView | null { return this.supports(session) ? (this.#contexts.get(session.id) ?? null) : null; }
  /**
   * The context meter's details: the model and effort of the thread's latest settings, else of its start, the
   * latest request's tokens and the plan usage windows; the server adds the session's limit.
   */
  details(session: Session): ProviderContextDetails {
    const settings = this.#current.get(session.id) ?? this.deps.runner.startSettings(session);
    return {
      provider: 'codex',
      model: settings?.model ?? null,
      effort: settings?.effort ?? null,
      parts: this.#parts.get(session.id) ?? null,
      windows: this.deps.runner.usageWindows(),
      usageNote: 'Codex sends its plan usage during a turn; none has come since Volant Code started.',
    };
  }
  requests(session: Session): NativeRequest[] { return [...this.#requests.values()].filter(r => r.sessionId === session.id && r.generation === this.deps.appServer.generation).map(r => r.view); }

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
      ? "The session's Codex settings are back to those Volant Code started it with."
      : `The session's Codex settings changed outside Volant Code: ${differences}. Every later turn uses them, messages sent from here included.`;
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
        if (typeof thread['name'] === 'string') this.deps.providerTitle?.(session.workItemId, thread['name'], 'provider-manual');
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
        const message = `Codex conversation unavailable: ${String(error)}`;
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
    const thread = await this.deps.runner.follow(session);
    if (this.#closed) return;
    if (typeof thread['name'] === 'string') this.deps.providerTitle?.(session.workItemId, thread['name'], 'provider-manual');
    await this.#history(session);
    if (this.#closed) return;
    this.#followed.set(session.id, this.#revision(session));
    for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
    this.#buffered.delete(session.id);
  }

  readEnded(session: Session): void {
    if (session.state !== 'ended' || session.nativeSessionId === null || this.#followed.get(session.id) === `ended:${this.#revision(session)}`) return;
    this.#log(session);
    this.#followed.set(session.id, `ended:${this.#revision(session)}`);
    void this.#history(session).then(() => {
      for (const item of this.#buffered.get(session.id) ?? []) this.#item(session, item, this.deps.now());
      this.#buffered.delete(session.id);
    }).catch(error => { this.#followed.delete(session.id); this.deps.log(`Codex history unavailable: ${String(error)}`, 'warn'); });
  }

  async #history(session: Session): Promise<Json[]> {
    const turns = await this.deps.runner.history(session.nativeSessionId!);
    if (this.#closed) return turns;
    for (const turn of turns) for (const item of items(turn)) this.#item(session, item, Number(turn['startedAt'] ?? 0) * 1_000);
    await this.deps.runner.restoreInstructions(session, turns);
    return turns;
  }

  #item(session: Session, item: Json, at: number): void {
    if (typeof item['id'] !== 'string') return;
    const time = typeof item['completedAtMs'] === 'number' ? item['completedAtMs'] : at || this.deps.now();
    if (item['type'] === 'userMessage') {
      const content = Array.isArray(item['content']) ? item['content'].map(object) : [];
      const text = content.filter(c => c['type'] === 'text').map(c => String(c['text'] ?? '')).join('\n');
      this.#log(session).message(item['id'], text, time, typeof item['clientId'] === 'string' ? item['clientId'] : null);
    } else if (item['type'] === 'agentMessage' && typeof item['text'] === 'string') {
      this.#log(session).reply(item['id'], item['text'], time);
    }
  }

  #event(event: Json): void {
    if (!['item/started', 'item/completed', 'serverRequest/resolved', 'turn/completed', 'thread/tokenUsage/updated', 'thread/settings/updated', 'thread/name/updated'].includes(String(event['method'])) && event['id'] === undefined) return;
    const params = object(event['params']);
    const session = typeof params['threadId'] === 'string' ? this.deps.sessionByNativeId(params['threadId']) : null;
    if (session === null || !this.supports(session) || session.state === 'ended') return;
    if (event['method'] === 'thread/name/updated' && typeof params['threadName'] === 'string') {
      this.deps.providerTitle?.(session.workItemId, params['threadName'], 'provider-manual');
      return;
    }
    if (event['method'] === 'thread/settings/updated') {
      const settings = threadSettings(object(params['threadSettings']));
      this.#current.set(session.id, settings);
      this.#settingsChanged(session, settings);
      return;
    }
    if (event['method'] === 'thread/tokenUsage/updated') {
      // The latest request's tokens are what the thread holds now.
      const usage = object(params['tokenUsage']);
      const last = object(usage['last']);
      const used = last['totalTokens'];
      const window = usage['modelContextWindow'];
      if (typeof used === 'number' && used > 0) {
        this.#contexts.set(session.id, codexContext(used, typeof window === 'number' ? window : null));
        this.#parts.set(session.id, codexParts(last));
      }
      return;
    }
    if (event['method'] === 'item/started' && object(params['item'])['type'] === 'fileChange') {
      const item = object(params['item']);
      this.#toolItems.set(`${session.id}:${String(item['id'])}`, item);
    }
    if (event['method'] === 'turn/completed') {
      this.#uncertainChecks.delete(session.id);
      this.#interrupts.get(`${String(params['threadId'])} ${String(object(params['turn'])['id'])}`)?.();
    }
    if (event['method'] === 'item/completed') {
      const item = object(params['item']);
      if (this.#followed.get(session.id) !== this.#revision(session)) this.#buffered.set(session.id, [...(this.#buffered.get(session.id) ?? []), item]);
      else this.#item(session, item, this.deps.now());
    }
    if (event['method'] === 'serverRequest/resolved') {
      for (const [id, request] of this.#requests) if (request.sessionId === session.id && request.nativeId === params['requestId']) this.#requests.delete(id);
      this.deps.viewChanged();
    }
    if (event['id'] !== undefined && typeof event['method'] === 'string' && (typeof event['id'] === 'string' || typeof event['id'] === 'number')) {
      const id = `${this.deps.appServer.generation}:${event['id']}`;
      const method = event['method'];
      const question = method === 'item/tool/requestUserInput';
      const permission = method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval';
      const questions = Array.isArray(params['questions']) ? params['questions'].map(object).map(q => ({ id: String(q['id']), question: String(q['question'] ?? q['header'] ?? ''), options: Array.isArray(q['options']) ? q['options'].map(o => String(object(o)['label'] ?? '')) : [], ...(q['isSecret'] === true ? { secret: true } : {}) })) : [];
      // Every entry keeps an ID of its own, an object one too, since two can share a kind; only those Volant Code offers show. A list that is
      // present but not a list offers nothing.
      const offered = DECISIONS.get(method) ?? new Map<string, string>();
      const listed = params['availableDecisions'];
      const available: unknown[] = listed === undefined || listed === null ? [...offered.keys()] : Array.isArray(listed) ? listed : [];
      const entries = new Map(available.map((entry, index) => [`d${index}`, entry] as const));
      const file = this.#toolItems.get(`${session.id}:${String(params['itemId'])}`);
      const diffs = Array.isArray(file?.['changes']) ? file['changes'].map(object).map(change => `${String(change['path'] ?? '')}\n${String(change['diff'] ?? '')}`).join('\n\n') : '';
      const title = [String(params['command'] ?? params['reason'] ?? (question ? 'Codex has a question' : 'Codex needs permission')), diffs, params['additionalPermissions'] === undefined ? '' : JSON.stringify(params['additionalPermissions']), params['networkApprovalContext'] === undefined ? '' : JSON.stringify(params['networkApprovalContext'])].filter(Boolean).join('\n\n');
      const decisions = [...entries].flatMap(([decision, entry]) => { const label = typeof entry === 'string' ? offered.get(entry) : undefined; return label === undefined ? [] : [{ id: decision, label }]; });
      this.#requests.set(id, { sessionId: session.id, generation: this.deps.appServer.generation, nativeId: event['id'], method, params, entries, view: { shape: 'request', id, kind: question ? 'question' : permission && decisions.length > 0 ? 'permission' : 'unsupported', title, questions, decisions } });
      this.deps.viewChanged();
    }
  }

  async answer(session: Session, id: string, answer: unknown): Promise<void> {
    const request = this.#requests.get(id);
    if (request === undefined || request.sessionId !== session.id || request.generation !== this.deps.appServer.generation) throw new Error('This Codex request is no longer pending.');
    if (request.view.kind === 'permission') {
      if (typeof answer !== 'string' || !request.view.decisions.some(decision => decision.id === answer)) throw new Error('Choose one of the offered decisions.');
      await this.deps.appServer.respond(request.nativeId, { decision: request.entries.get(answer) });
    } else if (request.view.kind === 'question') {
      const answers = object(answer);
      if (request.view.questions.some(q => typeof answers[q.id] !== 'string' || String(answers[q.id]).trim() === '')) throw new Error('Answer every question.');
      await this.deps.appServer.respond(request.nativeId, { answers: Object.fromEntries(request.view.questions.map(q => [q.id, { answers: [answers[q.id]] }])) });
    } else throw new Error('Answer this Codex request in its terminal.');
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
      const why = (reservation.current() ? null : SUPERSEDED) ?? guard.check();
      if (why !== null) return why;
      const threadId = session.nativeSessionId;
      if (threadId === null) return 'The session has no Codex thread yet.';
      const active = (await this.deps.runner.history(threadId)).filter((turn) => turn['status'] === 'inProgress');
      if (active.length === 0) return 'No turn runs.';
      const ended = active.map((turn) => new Promise<void>((resolve) => this.#interrupts.set(`${threadId} ${String(turn['id'])}`, resolve)));
      try {
        for (const turn of active) await this.deps.appServer.request('turn/interrupt', { threadId, turnId: turn['id'] }, () => (reservation.current() ? null : SUPERSEDED) ?? guard.check());
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(`Codex did not end the turn within ${INTERRUPT_MS / 1000} seconds; whether it was interrupted is unknown.`), INTERRUPT_MS); });
        const answer = await Promise.race([Promise.all(ended).then(() => null), late]);
        clearTimeout(timer);
        return answer;
      } finally {
        for (const turn of active) this.#interrupts.delete(`${threadId} ${String(turn['id'])}`);
      }
    } catch (error) {
      return `Codex interrupt failed: ${String(error)}`;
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
      const refused = (): string | null => (held.current() ? null : SUPERSEDED) ?? guard.check() ?? (this.deps.store.sessions.session(session.id)?.releasing ? 'This session is being released. Open it again before sending.' : null);
      // An open approval, or a turn its Deny and stop cancelled that has not ended, holds the message, checked again at each dispatch.
      const holding: { hold: MessageHold | null } = { hold: null };
      const check = (): string | null => refused() ?? ((holding.hold = guard.blocked?.() ?? null) === null ? null : HELD);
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
          const path = this.#skillPaths.get(session.id)?.get(name);
          if (path === undefined) { done({ delivery: 'not-sent', error: `Codex does not offer /${name} here.` }); return; }
          attachments.push({ type: 'skill', name, path });
          text = `$${text.slice(1)}`;
        }
        this.deps.store.conversations.updateMessage(message.id, { pastedAt: this.deps.now() });
        await this.deps.runner.send(session.nativeSessionId!, message.id, text, attachments, undefined, check);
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
    if (message.pastedAt === null && message.delivery !== 'uncertain') { done({ delivery: 'not-sent', error: 'The server restarted before sending the message.' }); return; }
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
    done({ delivery: 'uncertain', error: UNKNOWN });
  }

  async #skills(session: Session): Promise<void> {
    const result = await this.deps.appServer.request('skills/list', { cwds: [session.cwd] });
    const skills = Array.isArray(result['data']) ? result['data'].flatMap(entry => Array.isArray(object(entry)['skills']) ? (object(entry)['skills'] as unknown[]).map(object) : []) : [];
    this.#skillPaths.set(session.id, new Map(skills.filter(s => s['enabled'] === true && typeof s['name'] === 'string' && typeof s['path'] === 'string').map(s => [String(s['name']), String(s['path'])])));
    this.#commands.set(session.id, [{ name: 'compact', description: 'Compact the conversation' }, ...skills.filter(s => s['enabled'] === true && typeof s['name'] === 'string').map(s => ({ name: String(s['name']), description: String(s['description'] ?? '') }))]);
  }
}

/** A Codex thread's context: the tokens of its latest request against the window Codex reports. */
export function codexContext(used: number, window: number | null, model: string | null = null): ContextView {
  return { used, window: window !== null && window > 0 ? window : null, model };
}

/** A token-usage breakdown by kind: Codex counts the cached input inside `inputTokens` and the reasoning inside `outputTokens`. */
export function codexParts(last: Json): ContextParts {
  const n = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
  const cached = n(last['cachedInputTokens']);
  return { cacheRead: cached, cacheWrite: null, input: Math.max(0, n(last['inputTokens']) - cached), output: n(last['outputTokens']), reasoning: n(last['reasoningOutputTokens']) };
}
