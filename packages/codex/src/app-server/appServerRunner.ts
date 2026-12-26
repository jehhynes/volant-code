import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { extname, resolve } from 'node:path';
import type { LimitReading, HarnessRecord, Session } from '@volant/domain/model';
import type { CredentialPort, LiveState, Reconciled, SessionRunner, SessionTarget, StartAction, StartResult, StopReason, StopFailure } from '@volant/domain/contract/harness';
import { CREDENTIAL_VARIABLE } from '@volant/domain/reports/credential';
import { isThread, PERMISSION_PROMPT } from '../view.js';
import { isCodexPermissionMode } from '../settings.js';
import type { PermissionModeId } from '@volant/domain/harnesses/harness';
import { AppServer, AppServerError, CodexRestarting, object } from './appServer.js';
import type { Json } from './appServer.js';
import { codexPrompt } from '../args.js';
import { answeredSettings, startSettings } from './threadSettings.js';
import type { ThreadSettings } from './threadSettings.js';
import { CODEX_NOT_FOUND } from '../sessions/cliErrors.js';
import { threadOf, threadRecord } from '../sessions/record.js';
import type { DeliveredInstructions } from '../sessions/record.js';
import { STANDARD_SPEED } from '@volant/shared/models';

/**
 * A thread's config for its artifact folder `dir`, made with a `.gitignore` that ignores everything in it: its shell's `CLAUDE_ARTIFACTS_DIR`,
 * and, in a writable sandbox, the folder among its writable roots, so one outside the working folder takes writes too.
 */
function artifactsConfig(dir: string, permissions: Json): Json {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/.gitignore`, '*\n', { flag: 'wx' });
  } catch {
    // Made already, or not makeable: the session makes it when it writes.
  }

  return { 'shell_environment_policy.set.CLAUDE_ARTIFACTS_DIR': dir, ...(permissions['sandbox'] === 'workspace-write' ? { 'sandbox_workspace_write.writable_roots': [dir] } : {}) };
}

/**
 * A thread's config for its report credential: its shells' variable, set for that thread alone (codex.md P1); nothing without one. Codex applies it
 * only to a start, or a resume while no client, the asking one included, is subscribed to the thread (P3, X1, Y1).
 */
function credentialConfig(credential: string | null | undefined): Json {
  return credential == null ? {} : { [`shell_environment_policy.set.${CREDENTIAL_VARIABLE}`]: credential };
}

export interface AppServerRunnerDeps {
  appServer: AppServer;
  session(id: string): Session | null;
  sessions(): Session[];
  sessionByNative?(id: string): Session | null;
  canRevive?(session: Session): boolean;
  /** The permission mode a resumed thread runs with; without it a resume keeps what the daemon loads. A resume keeps the thread's model. */
  resumeOptions?(session: Session): { permissionMode: string };
  currentInstructions?(session: Session): string;
  /** Stores the session's record, as after the developer instructions are delivered to its thread. */
  saveRecord?(sessionId: string, record: HarnessRecord): void;
  log?(line: string): void;
  created(id: string, threadId: string): void;
  instructions(action: StartAction): string;
  /** A work item's artifact folder for a thread in `cwd` (`sessions.artifactsFolder`). */
  artifactsDir(cwd: string, workItemId: number): string;
  /** `limit`: the usage or rate limit a failed turn stopped at. */
  state(id: string, state: LiveState, detail: string | null, limit?: LimitReading): void;
  /** A reset time for a limit read earlier, from a rate-limit update that came after the failed turn. */
  limitFound?(id: string, limit: LimitReading): void;
  /** Reads the roster now, after any read in progress. */
  readRoster?(): void;
  /** Issues the report credential a thread's start or first join sends; none is sent without it. */
  credentials?: { port: CredentialPort; folder: string };
  now(): number;
}

/** A switch of a thread's model, effort or service tier that a `turn/start` carries; a null tier is the standard one (M193). */
export interface TurnOverrides {
  model?: string;
  effort?: string;
  serviceTier?: string | null;
}

/** Persistent threads in Codex's built-in daemon; no hook markers and no process kill per thread. */
/**
 * Whether Codex refused to read or resume a thread because it has no turn yet: "thread … is not materialized yet;
 * thread/turns/list is unavailable before first user message", or a resume's "no rollout found for thread id …". Such a thread has an empty
 * conversation, not a broken one.
 */
export function notMaterialized(error: unknown): boolean {
  return error instanceof AppServerError && error.refused && /not materialized|no rollout found/i.test(error.message);
}

/**
 * Whether Codex refused to read a thread whose rollout file it has not written yet: "failed to read thread: … rollout at … is empty", as for a
 * read a few milliseconds after the thread's first turn started (live check, 2026-12-07; a read 500 ms after worked).
 */
export function rolloutEmpty(error: unknown): boolean {
  return error instanceof AppServerError && error.refused && /rollout at .* is empty/i.test(error.message);
}

/** How long a stop or the conversation waits for a new thread's rollout, and how often a stop reads the thread again meanwhile. */
export const ROLLOUT_WAIT_MS = 3_000;
const ROLLOUT_RETRY_MS = 100;

// Codex installs its hooks apart from the runner (`installCodexHooks`) and has no fast markers, so the runner is the four methods its harness uses.
export class AppServerRunner implements Pick<SessionRunner, 'start' | 'observe' | 'stop' | 'reconcile'> {
  readonly #joined = new Map<string, number>();
  /** Counts each thread's stops and releases as each begins and ends, so a read can tell one ran since it began. */
  readonly #stops = new Map<string, number>();
  /** The stops and releases of each thread still running. */
  readonly #stopping = new Map<string, number>();
  readonly #states = new Map<string, { state: LiveState; detail: string | null }>();
  readonly #stateGeneration = new Map<string, number>();
  /** Each thread's read or join in progress, with the session's count of state notifications when it began (`#notified`). */
  readonly #following = new Map<string, { work: Promise<Json>; notified: number }>();
  /** Each session's count of state notifications, so a read that began before one never overwrites the state it gave. */
  readonly #notified = new Map<string, number>();
  readonly #subscriptions = new Map<string, number>();
  readonly #instructions = new Map<string, { hash: string; compactionId: string | null }>();
  readonly #configuring = new Map<string, Promise<void>>();
  readonly #compactions = new Map<string, string>();
  readonly #seenCompactions = new Map<string, Set<string>>();
  /** Whether each rate-limit window is used up, and its reset, as the latest `account/rateLimits/updated` gave it, by limit and window. */
  readonly #windows = new Map<string, { full: boolean; resetsAt: number | null }>();
  /** The limit each session's last failed turn stopped at, which a later rate-limit update can give a reset. */
  readonly #limits = new Map<string, LimitReading>();
  /** The settings each thread's first start or resume answer since the server started reported, by thread ID. */
  readonly #started = new Map<string, ThreadSettings>();
  readonly #permissionUpdates = new Map<string, string>();
  /** The connection generation each thread's subscription was made on, from its start or first join until it unsubscribes. */
  readonly #subscribed = new Map<string, number>();
  /** Threads whose rejoin before a message has not finished; the next message rejoins them again. */
  readonly #rejoins = new Set<string>();
  /** Each thread's resumes, one at a time, so it never has two joins in flight. */
  readonly #joins = new Map<string, Promise<unknown>>();

  constructor(readonly deps: AppServerRunnerDeps) {
    deps.appServer.listen((event) => {
      if (event['method'] === 'account/rateLimits/updated') {
        this.#rateLimits(object(object(event['params'])['rateLimits']));
        const resetsAt = this.#resetsAt();
        if (resetsAt !== null) {
          for (const [id, limit] of this.#limits) {
            if (limit.kind !== 'usage' || limit.resetsAt === resetsAt) continue;
            const updated = { ...limit, resetsAt, exact: true };
            this.#limits.set(id, updated);
            deps.limitFound?.(id, updated);
          }
        }
        return;
      }

      if (!['thread/status/changed', 'turn/started', 'turn/completed', 'item/completed'].includes(String(event['method'])) && event['id'] === undefined) return;
      const params = object(event['params']);
      const threadId = params['threadId'];
      if (typeof threadId !== 'string') return;
      const session = deps.sessionByNative?.(threadId) ?? deps.sessions().find(s => isThread(s) && s.nativeSessionId === threadId);
      if (session == null || !isThread(session) || session.state === 'ended' || session.released) return;
      if (event['method'] === 'item/completed') {
        const item = object(params['item']);
        if (item['type'] === 'contextCompaction' && typeof item['id'] === 'string') {
          void this.#refreshCompaction(session, item['id']).catch(error => {
            this.#joined.delete(threadId);
            deps.log?.(`Codex instruction refresh failed: ${String(error)}`);
          });
        }
        return;
      }
      let state: { state: LiveState; detail: string | null } | null = null;
      if (event['method'] === 'thread/status/changed') {
        state = threadState(object(params['status']));
        // Codex sets systemError as a turn fails, just before the turn's own turn/completed names the error and any usage limit. It is the
        // failure only after a turn known to have ended well; otherwise the turn's own end, or a roster read of its last turn, says why.
        if (state?.detail === SYSTEM_ERROR && this.#states.get(session.id)?.state !== 'idle') return;

        // A rejoin after a restart announces a thread idle whose turn this connection never followed, also when the turn was cut off (M210): a
        // roster read, asked for now, reads how its last turn ended.
        // A start left unconfirmed is read once its reconcile records it running.
        const inTurn = session.state === 'running' || session.state === 'waiting' || (session.state === 'starting' && session.promptless !== true);

        if (state?.state === 'idle' && inTurn && !this.#followedLive(session.id)) {
          if (session.state !== 'starting') deps.readRoster?.();
          return;
        }
      }
      if (event['method'] === 'turn/started') state = { state: 'running', detail: null };
      let limit: LimitReading | undefined;
      if (event['method'] === 'turn/completed') {
        const turn = object(params['turn']);
        limit = turn['status'] === 'failed' ? (turnLimit(object(turn['error']), this.#resetsAt()) ?? undefined) : undefined;
        state = limit !== undefined
          ? { state: 'failed', detail: 'rate_limit' }
          : turn['status'] === 'failed' || turn['status'] === 'interrupted'
          ? { state: 'failed', detail: String(object(turn['error'])['message'] ?? (turn['status'] === 'interrupted' ? 'The turn was interrupted.' : 'The turn failed.')) }
          : { state: 'idle', detail: null };
      }
      if (event['id'] !== undefined && typeof event['method'] === 'string') state = { state: 'waiting', detail: event['method'].endsWith('/requestApproval') ? PERMISSION_PROMPT : null };
      if (state !== null) {
        if (state.state === 'idle' && this.#states.get(session.id)?.state === 'failed') return;
        this.#notified.set(session.id, (this.#notified.get(session.id) ?? 0) + 1);
        this.#states.set(session.id, state);
        this.#stateGeneration.set(session.id, deps.appServer.generation);
        if (limit === undefined) {
          this.#limits.delete(session.id);
          deps.state(session.id, state.state, state.detail);
        } else {
          this.#limits.set(session.id, limit);
          deps.state(session.id, state.state, state.detail, limit);
        }
      }
    });
  }

  /** Whether the session's state was read or heard on the current connection. */
  #followedLive(sessionId: string): boolean {
    return this.#states.has(sessionId) && this.#stateGeneration.get(sessionId) === this.deps.appServer.generation;
  }

  /** Keeps each window of a sparse rate-limit update; a window at 100% holds its reset time. */
  #rateLimits(snapshot: Json): void {
    const id = String(snapshot['limitId'] ?? 'codex');
    for (const name of ['primary', 'secondary']) {
      const window = snapshot[name];
      if (window === null || typeof window !== 'object') continue;
      const fields = object(window);
      const used = fields['usedPercent'];
      this.#windows.set(`${id}/${name}`, { full: typeof used === 'number' && used >= 100, resetsAt: typeof fields['resetsAt'] === 'number' ? fields['resetsAt'] * 1000 : null });
    }
  }

  /** The latest reset of a full window, or null when no update named one. */
  #resetsAt(): number | null {
    const full = [...this.#windows.values()].filter(w => w.full && w.resetsAt !== null && w.resetsAt > this.deps.now()).map(w => w.resetsAt!);
    return full.length === 0 ? null : Math.max(...full);
  }

  async start(action: StartAction): Promise<StartResult> {
    if (!isCodexPermissionMode(action.permissionMode)) return { error: `Codex cannot use permission mode ${action.permissionMode}.` };
    let threadId: string | null = null;
    let attempted = false;
    try {
      const credential = action.launchId === undefined ? undefined : this.#issue(action.sessionId, action.launchId, action.launchId);
      if (credential === null) return { error: 'The session changed while it started; try again.' };
      const dir = this.deps.artifactsDir(action.cwd, action.workItemId);
      const permissions = permissionOptions(action.permissionMode);
      const instructions = this.deps.instructions(action);

      const result = await this.deps.appServer.request('thread/start', {
        cwd: action.cwd, ...permissionOptions(action.permissionMode),
        config: { ...object(permissions['config']), ...artifactsConfig(dir, permissions), ...(action.effort == null ? {} : { model_reasoning_effort: action.effort }), ...credentialConfig(credential) },
        ...(action.model === null ? {} : { model: action.model }),
        // A standard speed sends no tier; for a model that defaults to a faster tier, how Codex spells "no tier" is not yet checked (codex.md
        // M191), so an explicit Standard there runs at the faster tier.
        ...(action.speed == null || action.speed === STANDARD_SPEED ? {} : { serviceTier: action.speed }),
        developerInstructions: instructions,
      });
      const native = object(result['thread'])['id'];
      if (typeof native !== 'string') throw new Error('Codex returned no thread ID.');
      threadId = native;
      this.#answered(native, result);
      this.deps.created(action.sessionId, native);
      this.#joined.set(native, this.deps.appServer.generation);
      this.#subscribed.set(native, this.deps.appServer.generation);
      this.#rememberInstructions(action.sessionId, native, instructions, null);
      if (action.name !== '') await this.deps.appServer.request('thread/name/set', { threadId: native, name: action.name }).catch(() => {});
      if (action.prompt !== '') {
        const attachments: Json[] = [];
        const skill = /^\/([\w:-]+)(?=\s|$)/.exec(action.prompt)?.[1];
        if (skill !== undefined) {
          const listed = await this.deps.appServer.request('skills/list', { cwds: [action.cwd] }).catch((): Json => ({}));
          const groups = Array.isArray(listed['data']) ? listed['data'].map(object) : [];
          const found = groups.flatMap(g => Array.isArray(g['skills']) ? g['skills'].map(object) : []).find(s => s['enabled'] === true && s['name'] === skill && typeof s['path'] === 'string');
          if (found !== undefined) attachments.push({ type: 'skill', name: skill, path: found['path'] });
        }
        attempted = true;
        await this.send(native, `vc-start-${action.sessionId}`, codexPrompt(action.prompt), attachments, action.cwd);
      }
      return { nativeSessionId: native, shortId: native };
    } catch (error) {
      if (threadId !== null && attempted && !(error instanceof AppServerError && (error.refused || error.notSent))) {
        // A start whose response was lost may already be running. Never start its prompt a second time.
        try {
          const turns = await this.history(threadId);
          if (turns.some(turn => items(turn).some(item => item['clientId'] === `vc-start-${action.sessionId}`))) return { nativeSessionId: threadId, shortId: threadId };
        } catch { /* Keep the start pending until the daemon can confirm it. */ }
        return { nativeSessionId: threadId, shortId: threadId, pending: 'The first Codex message is unconfirmed. Volant Code will check again; Stop session or Delete before retrying.' };
      }
      const system = error as NodeJS.ErrnoException | null;

      // A spawn's error names the program's local path, which the session's error leaves out for paired devices.
      if (system?.code === 'ENOENT' || typeof system?.syscall === 'string') {
        this.deps.log?.(`Codex app-server start failed: ${String(error)}`);

        return system.code === 'ENOENT' ? { error: CODEX_NOT_FOUND, missing: true } : { error: `Codex app-server start failed (${system.code ?? system.syscall}).` };
      }

      return { error: `Codex app-server start failed: ${String(error)}` };
    }
  }

  async follow(session: Session): Promise<Json> {
    return this.#follow(session).work;
  }

  /** The thread's read or join, joining one in progress, with the session's count of state notifications when it began. */
  #follow(session: Session): { work: Promise<Json>; notified: number } {
    const id = session.nativeSessionId;
    if (id === null) return { work: Promise.reject(new Error('The Codex session has no thread ID.')), notified: this.#notified.get(session.id) ?? 0 };
    const pending = this.#following.get(id);
    if (pending !== undefined) return pending;
    const notified = this.#notified.get(session.id) ?? 0;
    const work = (async () => {
      const revision = this.subscription(session);
      // A connection found lost here is replaced before the join is judged, so the thread is rejoined on the new one.
      await this.deps.appServer.ready();
      const generation = this.deps.appServer.generation;
      const joined = this.#joined.get(id) === generation;
      const instructions = joined ? undefined : this.deps.currentInstructions?.(session);
      if (joined) return object((await this.deps.appServer.request('thread/read', { threadId: id }, this.#on(generation)))['thread']);
      const resumed = await this.#resume(session);
      this.#answered(id, resumed.result);
      if (this.subscription(session) === revision) {
        await this.#configure(session, instructions, this.#on(resumed.generation));
        this.#joined.set(id, resumed.generation);
      }
      return object(resumed.result['thread']);
    })().finally(() => this.#following.delete(id));
    const following = { work, notified };
    this.#following.set(id, following);
    return following;
  }

  subscription(session: Session): number { return this.#subscriptions.get(session.nativeSessionId ?? '') ?? 0; }

  /**
   * Joins the thread and gives it the current instructions when they changed, as before `/compact` and when an ended session resumes (Open in
   * terminal or a message to it). The thread's history keeps the instructions it was given, also when the daemon loads it again from disk.
   */
  async configure(session: Session, check?: () => string | null, launchId?: string): Promise<void> {
    if (session.nativeSessionId === null) throw new Error('The Codex session has no thread ID.');
    const instructions = this.deps.currentInstructions?.(session);
    const { result, generation } = await this.#resume(session, check, launchId);
    this.#answered(session.nativeSessionId, result);
    // Each later step goes on the connection the thread was resumed on, or not at all.
    const joined = this.#on(generation, check);
    // A session still in a retired mode keeps the settings its thread runs with.
    if (launchId !== undefined && session.permissionMode != null && isCodexPermissionMode(session.permissionMode)) {
      const actual = answeredSettings(result);
      const expected = startSettings(session.permissionMode, null);
      if (actual?.approvalPolicy !== expected.approvalPolicy || actual.approvalsReviewer !== expected.approvalsReviewer
        || actual.sandbox !== expected.sandbox || (expected.sandbox === 'workspace-write' && actual.network !== networkAccess(session.permissionMode))) {
        await this.setPermissionMode(session, session.permissionMode, joined);
      }
    }
    await this.#configure(session, instructions, joined);
    if (session.nativeSessionId !== null) this.#joined.set(session.nativeSessionId, generation);
  }

  async setPermissionMode(session: Session, mode: string, check?: () => string | null): Promise<void> {
    if (session.nativeSessionId === null || !isCodexPermissionMode(mode)) throw new Error('Codex cannot use this permission mode.');
    const { approvalPolicy, approvalsReviewer } = permissionOptions(mode);
    const artifacts = this.deps.artifactsDir(session.cwd, session.workItemId);
    const sandboxPolicy = mode === 'bypassPermissions' ? { type: 'dangerFullAccess' } : { type: 'workspaceWrite', networkAccess: networkAccess(mode), writableRoots: [artifacts] };
    const id = session.nativeSessionId;
    this.#permissionUpdates.set(id, mode);
    try {
      await this.deps.appServer.request('thread/settings/update', { threadId: id, approvalPolicy, approvalsReviewer, sandboxPolicy }, check);
    } finally {
      this.#permissionUpdates.delete(id);
    }
  }

  /**
   * Resumes an ended session's thread as `configure` does, then leaves it unjoined, so the conversation's next follow rejoins it and the daemon
   * replays a question or approval that arrived while the session still read as ended. `check` runs before each write, as for
   * `configure`; `launchId` is the launch the session is held under once resumed, which the join's report credential is issued for.
   */
  async resumeThread(session: Session, check?: () => string | null, launchId?: string): Promise<void> {
    await this.configure(session, check, launchId);
    if (session.nativeSessionId !== null) this.#joined.delete(session.nativeSessionId);
  }

  /**
   * A running turn or another subscriber can keep the old shell environment across a reconnect. Derive the same value for that launch
   * whether Codex applies the override or keeps it. Stop and resume assigns a new launch. Only hashes go in the database.
   */
  #issue(sessionId: string, expected: string, launch: string): string | null | undefined {
    const credentials = this.deps.credentials;
    if (credentials === undefined) return undefined;

    const path = resolve(credentials.folder, 'codex-credential.key');
    if (!existsSync(path)) writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
    const key = readFileSync(path);
    if (key.length !== 32) throw new Error('Invalid Codex credential key. Remove codex-credential.key and resume the affected sessions.');

    const value = createHmac('sha256', key).update(JSON.stringify([sessionId, launch])).digest('base64url');
    return credentials.port.issue(sessionId, expected, launch, `vsc_${value}`);
  }

  /** `check` for a request prepared for connection `generation`: refused unsent once that connection is replaced, as by a later check that found it lost. */
  #on(generation: number, check?: () => string | null): () => string | null {
    return () => (this.deps.appServer.generation === generation ? null : 'The connection to Codex was replaced before the request was sent; try again.') ?? check?.() ?? null;
  }

  /** Only the first join on a connection sends the credential. A new launch waits for the resumed transition to confirm it. */
  #resume(session: Session, check?: () => string | null, launchId = session.launchId ?? undefined): Promise<{ result: Json; generation: number }> {
    const id = session.nativeSessionId!;
    const work = (this.#joins.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      // As for `follow`: the credential is judged on the connection the resume goes on.
      await this.deps.appServer.ready();
      const generation = this.deps.appServer.generation;
      const credential = this.#subscribed.get(id) === generation || session.launchId == null || launchId === undefined ? null : this.#issue(session.id, session.launchId, launchId);
      const result = await this.deps.appServer.request('thread/resume', { threadId: id, excludeTurns: true, ...this.#resumeOptions(session, credential) }, this.#on(generation, check));
      this.#subscribed.set(id, generation);
      if (credential != null && launchId === session.launchId) this.deps.credentials?.port.settle(session.id, credential);
      return { result, generation };
    }).finally(() => { if (this.#joins.get(id) === work) this.#joins.delete(id); });
    this.#joins.set(id, work);
    return work;
  }

  /**
   * The start's working folder, permissions and artifact folder, for a thread the daemon loads again from disk, and its report credential; a
   * loaded thread keeps its sandbox. No model, so the thread keeps the one it last ran with, which Codex reads from its rollout when it loads the
   * thread.
   */
  #resumeOptions(session: Session, credential: string | null | undefined): Json {
    const options = this.deps.resumeOptions?.(session);
    if (options === undefined || !isCodexPermissionMode(options.permissionMode)) return credential == null ? {} : { config: credentialConfig(credential) };
    const permissions = permissionOptions(options.permissionMode);
    return {
      cwd: session.cwd, ...permissions,
      config: { ...object(permissions['config']), ...artifactsConfig(this.deps.artifactsDir(session.cwd, session.workItemId), permissions), ...credentialConfig(credential) },
    };
  }

  async #configure(session: Session, instructions: string | undefined, check?: () => string | null): Promise<void> {
    const id = session.nativeSessionId;
    if (id === null || instructions === undefined) return;
    const work = (this.#configuring.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const stored = this.#delivered(session.id);
      const compactionId = this.#compactions.get(id) ?? stored?.compactionId ?? null;
      const delivered = this.#instructions.get(id) ?? { hash: stored?.hash, compactionId: stored?.compactionId ?? null };
      if (delivered.hash === createHash('sha256').update(instructions).digest('hex') && delivered.compactionId === compactionId) return;
      // resume ignores changed developerInstructions on an already loaded thread.
      await this.deps.appServer.request('thread/inject_items', { threadId: id, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: instructions }] }] }, check);
      this.#rememberInstructions(session.id, id, instructions, compactionId);
    }).finally(() => { if (this.#configuring.get(id) === work) this.#configuring.delete(id); });
    this.#configuring.set(id, work);
    await work;
  }

  #rememberInstructions(sessionId: string, threadId: string, instructions: string, compactionId: string | null): void {
    const hash = createHash('sha256').update(instructions).digest('hex');
    this.#instructions.set(threadId, { hash, compactionId });
    this.deps.saveRecord?.(sessionId, threadRecord({ hash, compactionId }));
  }

  /** The instructions the session's stored record says were delivered to its thread. */
  #delivered(sessionId: string): DeliveredInstructions | null {
    const stored = this.deps.session(sessionId);

    return stored === null ? null : (threadOf(stored)?.instructions ?? null);
  }

  async #refreshCompaction(session: Session, compactionId: string): Promise<void> {
    if (session.nativeSessionId === null || session.releasing || session.released || session.state === 'ended') return;
    const stored = this.#delivered(session.id);
    const current = this.#compactions.get(session.nativeSessionId) ?? stored?.compactionId ?? null;
    let seen = this.#seenCompactions.get(session.nativeSessionId);
    if (seen === undefined) {
      seen = new Set(current === null ? [] : [current]);
      this.#seenCompactions.set(session.nativeSessionId, seen);
    }
    if (seen.has(compactionId) && current !== compactionId) return;
    seen.add(compactionId);
    this.#compactions.set(session.nativeSessionId, compactionId);
    const delivered = this.#instructions.get(session.nativeSessionId) ?? { hash: stored?.hash, compactionId: stored?.compactionId };
    if (delivered.hash != null && delivered.compactionId === compactionId) return;
    await this.#configure(session, this.deps.currentInstructions?.(session));
  }

  /** Conversation recovery only; history reads and Stop never depend on injecting instructions. */
  async restoreInstructions(session: Session, turns: Json[]): Promise<void> {
    const compacted = turns.flatMap(items).filter(item => item['type'] === 'contextCompaction').at(-1);
    if (typeof compacted?.['id'] !== 'string') return;
    try { await this.#refreshCompaction(session, compacted['id']); }
    catch (error) {
      if (session.nativeSessionId !== null) this.#joined.delete(session.nativeSessionId);
      this.deps.log?.(`Codex instruction refresh failed: ${String(error)}`);
    }
  }

  /**
   * The settings the session's thread ran with when this server first started or joined it, as the daemon answered; else those its options give,
   * with no model, or null with no `resumeOptions`. A settings change found later is measured against them.
   */
  startSettings(session: Session): ThreadSettings | null {
    const answered = session.nativeSessionId === null ? undefined : this.#started.get(session.nativeSessionId);
    if (answered !== undefined) {
      const mode = this.#permissionUpdates.get(session.nativeSessionId!) ?? session.permissionMode;
      if (mode == null || !isCodexPermissionMode(mode)) return answered;
      const { approvalPolicy, approvalsReviewer, sandbox } = startSettings(mode, null);
      return { ...answered, approvalPolicy, approvalsReviewer, sandbox, network: networkAccess(mode) };
    }
    const options = this.deps.resumeOptions?.(session);
    return options === undefined || !isCodexPermissionMode(options.permissionMode) ? null : startSettings(options.permissionMode, null);
  }

  /** Keeps the first settings the daemon answered for a thread; a later answer can already hold a change made outside Volant Code. */
  #answered(threadId: string, answer: Json): void {
    const settings = answeredSettings(answer);
    if (settings !== null && !this.#started.has(threadId)) this.#started.set(threadId, settings);
  }

  /** Whether the thread has a turn; Codex keeps no rollout of a thread before its first, so no other client can resume it yet. */
  async hasTurns(threadId: string): Promise<boolean> {
    try {
      const page = await this.deps.appServer.request('thread/turns/list', { threadId, limit: 1, itemsView: 'notLoaded' });
      return Array.isArray(page['data']) && page['data'].length > 0;
    } catch (error) {
      if (notMaterialized(error)) return false;
      throw error;
    }
  }

  /** The thread's turns, oldest first; none for a thread Codex has not materialized yet, before its first user message. */
  async history(threadId: string, check?: () => string | null): Promise<Json[]> {
    const turns: Json[] = [];
    let cursor: string | undefined;
    do {
      let page: Json;
      try {
        page = await this.deps.appServer.request('thread/turns/list', { threadId, sortDirection: 'asc', itemsView: 'full', limit: 100, ...(cursor === undefined ? {} : { cursor }) }, check);
      } catch (error) {
        if (turns.length === 0 && notMaterialized(error)) return [];
        throw error;
      }
      if (!Array.isArray(page['data'])) throw new Error('Codex returned no history.');
      turns.push(...page['data'].map(object));
      cursor = typeof page['nextCursor'] === 'string' ? page['nextCursor'] : undefined;
      if (turns.length > 10_000) throw new Error('Codex history exceeds 10,000 turns.');
    } while (cursor !== undefined);
    return turns;
  }

  /**
   * Starts a turn with the message, or adds it to the running one. `overrides`, a switch of the thread's model, effort or service tier, apply
   * from this turn on (M193); the thread's baseline for settings changed outside Volant Code moves to them before the request, since Codex
   * reports the new settings before it answers, and back when the request is refused or not sent.
   */
  async send(threadId: string, clientId: string, text: string, attachments: Json[] = [], cwd?: string, check?: () => string | null, overrides?: TurnOverrides): Promise<void> {
    const session = this.deps.sessionByNative?.(threadId) ?? this.deps.sessions().find(s => s.nativeSessionId === threadId);
    const before = this.#started.get(threadId);
    const base = overrides === undefined ? null : (before ?? (session === undefined || session === null ? null : this.startSettings(session)));

    if (overrides !== undefined && base !== null) {
      this.#started.set(threadId, { ...base, ...(overrides.model === undefined ? {} : { model: overrides.model }), ...(overrides.effort === undefined ? {} : { effort: overrides.effort }) });
    }

    try {
      let generation: number;
      try {
        // A thread this connection did not start or join, as after a restart of the daemon or the server, or whose rejoin did not finish, is joined
        // first: a new daemon refuses its turn/start as not found, or loads it without Volant Code's resume (codex.md M203, M211). A thread that
        // `resumeThread` left unjoined is not.
        await this.deps.appServer.ready();
        generation = this.deps.appServer.generation;
        const subscribed = this.#subscribed.get(threadId);
        const joined = this.#joined.get(threadId);
        if (session != null && !session.released && session.state !== 'ended'
          && (subscribed !== generation || (joined !== undefined && joined !== generation) || this.#rejoins.has(threadId))) {
          this.#rejoins.add(threadId);
          await this.configure(session, check);
          this.#rejoins.delete(threadId);
          generation = this.#joined.get(threadId)!;
        }
      } catch (error) {
        throw unsent(error);
      }
      // A system error comes only from reaching Codex again, before the write.
      await this.deps.appServer.request('turn/start', { threadId, clientUserMessageId: clientId, input: [...codexInput(text, cwd ?? session?.cwd ?? process.cwd()), ...attachments], ...overrides }, this.#on(generation, check))
        .catch((error: unknown) => { throw error instanceof AppServerError ? error : unsent(error); });
    } catch (error) {
      if (base !== null && error instanceof AppServerError && (error.refused || error.notSent)) {
        if (before === undefined) this.#started.delete(threadId);
        else this.#started.set(threadId, before);
      }
      throw error;
    }
  }

  async observe(sessions: Session[]): Promise<Awaited<ReturnType<SessionRunner['observe']>>> {
    const stops = this.#stopsNow(sessions);
    try {
      const observed = [];
      const unobserved: string[] = [];
      for (const session of sessions) {
        if (session.nativeSessionId === null) continue;
        // A pending release decides whether the session ends; it can still be canceled by a new turn.
        if (session.releasing) { unobserved.push(session.id); continue; }
        // Checked as the read reaches the session, since joining the thread would hold a turn a stop ended while the read went through earlier ones.
        if (this.#stopBegan(session, stops)) { unobserved.push(session.id); continue; }
        if (session.state === 'ended' && this.deps.canRevive?.(session) !== true) continue;
        let notified = this.#notified.get(session.id) ?? 0;
        // A state notification that came while the read ran is newer than the read, so the read reports it and changes nothing.
        const notifiedSince = (): boolean => (this.#notified.get(session.id) ?? 0) !== notified;
        const notifiedState = () => {
          const cached = this.#states.get(session.id);
          if (cached === undefined) { unobserved.push(session.id); return; }
          const limit = cached.state === 'failed' ? this.#limits.get(session.id) : undefined;
          observed.push({ sessionId: session.id, ...cached, ...(limit === undefined ? {} : { limit }) });
        };
        try {
        let thread: Json;
        if (session.state === 'ended' || session.released) thread = object((await this.deps.appServer.request('thread/read', { threadId: session.nativeSessionId }))['thread']);
        else {
          const following = this.#follow(session);
          // A read another caller began earlier is as old as its start.
          notified = following.notified;
          thread = await following.work;
        }
        if (notifiedSince()) { notifiedState(); continue; }
        // An ended session stays ended unless its thread runs again; a released one that has not ended is observed like any other.
        if (session.state === 'ended' && object(thread['status'])['type'] !== 'active') continue;
        const read = threadState(object(thread['status']));
        // An unknown status is not observed: the session neither ends nor changes state.
        if (read === null) { unobserved.push(session.id); continue; }
        let state = read;
        // A status can say idle after a failed turn, and says systemError for any failed turn; the turn's explicit failure takes precedence.
        let last = this.#states.get(session.id);
        const systemError = read.detail === SYSTEM_ERROR;
        const known = this.#followedLive(session.id);
        // The listed turn's limit: undefined when no turn was listed, null when it read none.
        let listedLimit: LimitReading | null | undefined;
        // A failure the status alone gave names no turn, so the last turn is read for one that does.
        if ((state.state === 'idle' && !known) || (systemError && !(known && last?.state === 'failed' && last.detail !== SYSTEM_ERROR))) {
          const result = await this.deps.appServer.request('thread/turns/list', { threadId: session.nativeSessionId, sortDirection: 'desc', itemsView: 'notLoaded', limit: 1 });
          const tail = Array.isArray(result['data']) ? object(result['data'][0]) : null;
          const failure = this.#failure(tail);
          listedLimit = failure?.limit ?? null;
          // A turn still in progress has not failed yet; its turn/completed or a later read settles it.
          last = failure !== null ? { state: failure.state, detail: failure.detail } : systemError && tail?.['status'] === 'inProgress' ? { state: 'running', detail: null } : undefined;
        }
        if (notifiedSince()) { notifiedState(); continue; }
        // The listed turn read no limit, so the failure replays as one only from a later turn's reading.
        if (listedLimit === null) this.#limits.delete(session.id);
        else if (listedLimit !== undefined) this.#limits.set(session.id, listedLimit);
        if ((state.state === 'idle' || systemError) && (last?.state === 'failed' || (systemError && last?.state === 'running'))) state = last!;
        this.#states.set(session.id, state);
        this.#stateGeneration.set(session.id, this.deps.appServer.generation);
        // A failed turn replays its limit only from the reading `turnLimit` gave it, live or listed, never from its detail's text.
        const replayed = state.state === 'failed' ? this.#limits.get(session.id) : undefined;
        // An ended thread that runs again, as after a client outside Volant Code resumed it, is held again under a new launch.
        observed.push({ sessionId: session.id, ...state, ...(replayed === undefined ? {} : { limit: replayed }), ...(session.state === 'ended' ? { launchId: randomUUID() } : {}) });
        } catch (error) {
          if (error instanceof AppServerError && error.refused && notifiedSince()) { notifiedState(); continue; }
          if (error instanceof CodexRestarting) {
            const drained = await this.#drained(session.nativeSessionId, error.generation);

            if (drained === null) unobserved.push(session.id);
            else observed.push({ sessionId: session.id, ...drained });
            continue;
          }
          // A new thread whose rollout Codex has not written yet cannot be read: its state is not known yet, not failed.
          if (rolloutEmpty(error)) { unobserved.push(session.id); continue; }
          if (error instanceof AppServerError && error.refused) {
            if (session.state !== 'ended' && !/not found|no .*thread|archived|does not exist/i.test(error.message)) observed.push({ sessionId: session.id, state: 'failed' as const, detail: error.message });
            continue;
          }
          throw error;
        }
      }
      return { sessions: observed, ...(unobserved.length > 0 ? { unobserved } : {}) };
    } catch (error) { return { error: String(error) }; }
  }

  /** How a listed turn failed, with the limit it stopped at; null for one that did not fail. */
  #failure(turn: Json | null): { state: 'failed'; detail: string; limit?: LimitReading } | null {
    const limit = turn?.['status'] === 'failed' ? turnLimit(object(turn['error']), this.#resetsAt()) : null;
    if (limit !== null) return { state: 'failed', detail: 'rate_limit', limit };
    return turn?.['status'] === 'failed' || turn?.['status'] === 'interrupted' ? { state: 'failed', detail: String(object(turn['error'])['message'] ?? 'The turn was interrupted.') } : null;
  }

  /**
   * The state of a thread whose daemon refused to join it as it shuts down, read on that connection alone: the daemon after it says `idle` of a
   * turn it never ran. Null when it cannot tell, for the next read, which joins the thread once a new daemon runs.
   */
  async #drained(threadId: string, generation: number): Promise<{ state: LiveState; detail: string | null; limit?: LimitReading } | null> {
    const same = this.#on(generation);
    try {
      const state = threadState(object(object((await this.deps.appServer.request('thread/read', { threadId }, same))['thread'])['status']));
      if (state === null || state.state === 'running' || state.state === 'waiting') return state;
      const listed = await this.deps.appServer.request('thread/turns/list', { threadId, sortDirection: 'desc', itemsView: 'notLoaded', limit: 1 }, same);
      const turn = Array.isArray(listed['data']) ? object(listed['data'][0]) : null;
      return this.#failure(turn) ?? (turn?.['status'] === 'completed' ? { state: 'idle', detail: null } : null);
    } catch { return null; }
  }

  /**
   * Interrupts a running turn, for a stop, and leaves the thread. With `launchId`, each write goes only while the session, when it still exists,
   * runs under that launch, so a late stop never ends a later launch's thread.
   */
  async stop(target: SessionTarget, reason: StopReason): Promise<StopFailure | null> {
    const threadId = target.shortId ?? this.deps.session(target.sessionId)?.nativeSessionId;
    if (threadId == null) return null;
    this.#stopRuns(threadId, 1);
    try {
      return await this.#stopThread(threadId, target, reason);
    } finally {
      this.#stopRuns(threadId, -1);
    }
  }

  /** Counts a stop or release of the thread beginning (1) or ending (-1). */
  #stopRuns(threadId: string, change: 1 | -1): void {
    this.#stops.set(threadId, (this.#stops.get(threadId) ?? 0) + 1);
    this.#stopping.set(threadId, (this.#stopping.get(threadId) ?? 0) + change);
    if (this.#stopping.get(threadId) === 0) this.#stopping.delete(threadId);
  }

  async #stopThread(threadId: string, target: SessionTarget, reason: StopReason): Promise<StopFailure | null> {
    const check = (): string | null => {
      const now = target.launchId == null ? null : this.deps.session(target.sessionId);
      return now == null || now.launchId === target.launchId ? null : 'the session runs under another launch now, so its thread was left as it is';
    };
    try {
      const thread = await this.#readForStop(threadId);
      if (object(object(thread['thread'])['status'])['type'] === 'active') {
        if (reason === 'release') return { error: 'The Codex thread started a new turn; release was canceled.', canceled: true };
        const turns = await this.history(threadId);
        const active = turns.filter(t => t['status'] === 'inProgress');
        if (active.length === 0) return { error: 'Codex has not identified its running turn; try Stop session again.' };
        for (const turn of active) await this.deps.appServer.request('turn/interrupt', { threadId, turnId: turn['id'] }, check);
      }
      this.#subscriptions.set(threadId, (this.#subscriptions.get(threadId) ?? 0) + 1);
      this.#joined.delete(threadId);
      await this.#following.get(threadId)?.work.catch(() => {});
      await this.deps.appServer.request('thread/unsubscribe', { threadId }, check);
      this.#joined.delete(threadId);
      this.#subscribed.delete(threadId);
      return null;
    } catch (error) { return { error: `Codex ${reason} failed: ${String(error)}` }; }
  }

  /** Each session's thread's count of stops and releases begun and ended, which a read that joins its sessions one by one checks as it reaches each. */
  #stopsNow(sessions: Session[]): Map<string, number> {
    return new Map(sessions.map((session) => [session.id, this.#stops.get(session.nativeSessionId ?? '') ?? 0]));
  }

  /** Whether a stop or release of the session's thread runs now, or began or ended since `stops` was counted. */
  #stopBegan(session: Session, stops: ReadonlyMap<string, number>): boolean {
    const thread = session.nativeSessionId ?? '';

    return this.#stopping.has(thread) || (this.#stops.get(thread) ?? 0) !== stops.get(session.id);
  }

  /**
   * Reads the thread for a stop, reading again while the rollout of a thread whose first turn has just started is empty, until `ROLLOUT_WAIT_MS`
   * after the first read; a read itself can still take up to the connection's timeout.
   */
  async #readForStop(threadId: string): Promise<Json> {
    const deadline = Date.now() + ROLLOUT_WAIT_MS;

    for (;;) {
      try {
        return await this.deps.appServer.request('thread/read', { threadId });
      } catch (error) {
        if (!rolloutEmpty(error) || Date.now() + ROLLOUT_RETRY_MS > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, ROLLOUT_RETRY_MS));
        // A timer that woke late starts no read past the deadline.
        if (Date.now() > deadline) throw error;
      }
    }
  }

  async reconcile(sessions: Session[]): Promise<Reconciled[]> {
    const stops = this.#stopsNow(sessions);
    const results: Reconciled[] = [];
    for (const session of sessions) {
      // Checked as it reaches the session, as `observe` does; one a stop began for meanwhile gets no answer and stays as it is.
      if (this.#stopBegan(session, stops)) continue;
      if (session.nativeSessionId === null) { results.push({ sessionId: session.id, failed: 'The server stopped before Codex returned its thread ID.' }); continue; }
      try {
        await this.follow(session);
        const history = await this.history(session.nativeSessionId);
        if (session.promptless !== true && !history.some(t => items(t).some(i => i['clientId'] === `vc-start-${session.id}`))) {
          results.push({ sessionId: session.id, pending: 'The first Codex message is unconfirmed. Stop session or Delete before retrying.' });
        } else results.push({ sessionId: session.id, started: { shortId: session.nativeSessionId, nativeSessionId: session.nativeSessionId } });
      } catch (error) { results.push({ sessionId: session.id, pending: String(error) }); }
    }
    return results;
  }
}

/**
 * The limit a failed turn's error names: `usageLimitExceeded` a usage limit, `rateLimitExceeded` a throttle, with the reset of a
 * full rate-limit window when an update gave one. Null for any other error.
 */
export function turnLimit(error: Json, resetsAt: number | null): LimitReading | null {
  const info = error['codexErrorInfo'];
  if (info !== 'usageLimitExceeded' && info !== 'rateLimitExceeded') return null;
  const message = typeof error['message'] === 'string' ? error['message'].slice(0, 500) : null;
  return { kind: info === 'usageLimitExceeded' ? 'usage' : 'throttle', window: null, resetsAt, exact: resetsAt !== null, cli: false, message };
}

/** A failure before turn/start was written: the message was not sent. A system error's text, which can name a local path, is left out. */
function unsent(error: unknown): AppServerError {
  if (error instanceof AppServerError && (error.refused || error.notSent)) return error;
  const system = error as NodeJS.ErrnoException | null;
  const detail = typeof system?.syscall === 'string' ? `${system.code ?? system.syscall}` : error instanceof Error ? error.message : String(error);

  return new AppServerError(`Codex could not be reached or could not rejoin the thread, so the message was not sent (${detail}); send it again.`, false, true);
}

export function items(turn: Json): Json[] { return Array.isArray(turn['items']) ? turn['items'].map(object) : []; }

/** A thread's `systemError` status, which Codex sets when a turn fails, as the detail of a failure no turn names. */
export const SYSTEM_ERROR = 'Codex reported a system error.';

/** A thread's state from its status; null for a status type Codex did not document, which says nothing about the thread. */
export function threadState(status: Json): { state: LiveState; detail: string | null } | null {
  if (status['type'] === 'systemError') return { state: 'failed', detail: SYSTEM_ERROR };
  if (status['type'] === 'idle' || status['type'] === 'notLoaded') return { state: 'idle', detail: null };
  if (status['type'] !== 'active') return null;
  const flags = Array.isArray(status['activeFlags']) ? status['activeFlags'] : [];
  if (flags.includes('waitingOnApproval')) return { state: 'waiting', detail: PERMISSION_PROMPT };
  if (flags.includes('waitingOnUserInput')) return { state: 'waiting', detail: null };
  return { state: 'running', detail: null };
}

/**
 * A mode's thread settings. Accept edits is Codex's own ask-for-approval setting without network access: edits in the workspace and commands
 * inside the sandbox run, and anything that leaves the sandbox or uses the network asks the operator (operator decision 2026-12-18); Auto sends
 * those asks to Codex's automatic review and has network access, which skills need for gh and the like, as a model does not always ask to
 * escalate a refused call; Bypass permissions is full access.
 */
export function permissionOptions(mode: PermissionModeId): Json {
  if (mode === 'bypassPermissions') return { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access' };

  return { approvalPolicy: 'on-request', approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user', sandbox: 'workspace-write', config: { 'sandbox_workspace_write.network_access': networkAccess(mode) } };
}

/** A mode's sandbox network access: on for Auto, off for Accept edits; null for Bypass permissions, which has no sandbox. */
export function networkAccess(mode: PermissionModeId): boolean | null {
  return mode === 'bypassPermissions' ? null : mode === 'auto';
}

/** Text file mentions remain readable paths; local image mentions are explicit app-server image inputs. */
export function codexInput(text: string, cwd: string): Json[] {
  const images = new Set<string>();
  for (const match of text.matchAll(/@(?:"([^"]+)"|([^\s]+))/g)) {
    const path = resolve(cwd, match[1] ?? match[2]!);
    if (/^\.(png|jpe?g|gif|webp)$/i.test(extname(path)) && existsSync(path)) images.add(path);
  }
  return [{ type: 'text', text }, ...[...images].map(path => ({ type: 'localImage', path }))];
}
