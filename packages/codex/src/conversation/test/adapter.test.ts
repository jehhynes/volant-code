import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session } from '@volant/domain/model';
import type { ConversationPorts, ConversationSink, DeliveryOutcome, ModelSwitch } from '@volant/domain/contract/conversation';
import type { MessageHold, PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import type { ResolveGuard } from '@volant/domain/contract/conversation';
import { AppServerError, CodexRestarting } from '../../app-server/appServer.js';
import type { AppServer, Json } from '../../app-server/appServer.js';
import type { AppServerRunner } from '../../app-server/appServerRunner.js';
import { CodexConversationAdapter, PARTIAL_MS } from '../adapter.js';
import { codexToolLabel } from '../tools.js';
import { threadRecord } from '../../sessions/record.js';

const recorded = JSON.parse(readFileSync(new URL('../../test/fixtures/app-server.json', import.meta.url), 'utf8')) as { user: Json; reply: Json; question: Json };
/** Approval requests recorded from Codex CLI 0.177.1's app-server (`fixtures/README.md`). */
const approvals = JSON.parse(readFileSync(new URL('../../test/fixtures/approvals.json', import.meta.url), 'utf8')) as { command: Json; fileChangeStarted: Json; fileChange: Json };
/** What an MCP server asked through Codex CLI 0.180.0's app-server: a form, and a page to open (`fixtures/README.md`). */
const elicitations = JSON.parse(readFileSync(new URL('../../test/fixtures/elicitations.json', import.meta.url), 'utf8')) as { form: Json; url: Json };
const START = { model: 'gpt-a', effort: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access', network: null, mode: 'default' };

const thread = (patch: Partial<Session> = {}): Session =>
  ({ id: 's1', workItemId: 1, harness: 'codex', harnessRecord: threadRecord(null), nativeSessionId: 'thread-1', launchId: 'launch-1', state: 'idle', releasing: false, released: false, cwd: 'D:/git/widgets', ...patch }) as Session;

/**
 * The adapter over a stub app-server whose events the test emits, a stub runner whose history the test sets, and a store of `sessions` and the
 * messages the test adds. Each session's sink records what the adapter wrote.
 */
function setup(sessions: Session[] = [thread()]) {
  const stored = new Map(sessions.map((one) => [one.id, one]));
  const messages = new Map<string, ConversationMessage>();
  const written: string[] = [];
  /** The entries an earlier server stored. */
  const known = new Set<string>();
  /** How many of the history's first items retention deleted. */
  const pruned = { items: 0 };
  const logs: string[] = [];
  const warnings: string[] = [];
  let changed = 0;
  let now = 1_000;
  let receive = (_event: Json): void => {};
  let lose = (): void => {};
  const ended: Array<[string, PermissionRequest, PermissionEnd]> = [];
  const switched: unknown[][] = [];
  const appServer = {
    generation: 1,
    connection: 'c1',
    restarting: false,
    listen: (listener: (event: Json) => void) => ((receive = listener), () => {}),
    listenLost: (listener: () => void) => ((lose = listener), () => {}),
    request: vi.fn(async (_method: string, _params?: Json, _check?: () => string | null): Promise<Json> => ({ data: [] })),
    respond: vi.fn(async () => {}),
  };
  let turns: Json[] = [];
  const runner = {
    setPermissionMode: vi.fn(async () => {}),
    startSettings: vi.fn((): typeof START | null => START),
    subscription: () => 0,
    follow: vi.fn(async (): Promise<Json> => ({ status: { type: 'idle' } })),
    history: vi.fn(async (_threadId: string, check?: () => string | null) => {
      const why = check?.() ?? null;

      if (why !== null) throw new AppServerError(why, false, true);
      return turns;
    }),
    hasTurns: vi.fn(async (_threadId: string) => true),
    restoreInstructions: vi.fn(async () => {}),
    configure: vi.fn(async () => {}),
    send: vi.fn(async (..._args: unknown[]) => {}),
  };
  const store = {
    sessions: { session: (id: string) => stored.get(id) ?? null, sessionByNativeId: (native: string) => [...stored.values()].find((one) => one.nativeSessionId === native) ?? null },
    conversations: {
      openMessages: () => [...messages.values()].filter((one) => one.delivery === 'open' || one.delivery === 'uncertain'),
      message: (id: string) => messages.get(id) ?? null,
      hasTranscriptEntry: (_session: string, id: string) => known.has(id),
      prunedEntries: () => pruned.items,
      updateMessage: (id: string, patch: Partial<ConversationMessage>) => messages.set(id, { ...messages.get(id)!, ...patch }),
    },
  };
  const sink = (session: Session): ConversationSink => ({
    message: (nativeId, text, _at, clientId) => written.push(`${session.id} message ${nativeId} ${clientId ?? '-'} ${text}`),
    reply: (nativeId, text, _at, aside, partial) => written.push(`${session.id} ${partial === true ? 'partial ' : ''}${aside === true ? 'aside' : 'reply'} ${nativeId} ${text}`),
    settle: (nativeId) => written.push(`${session.id} settled ${nativeId}`),
    note: (text, _line, key) => written.push(`${session.id} note ${text}${key === undefined ? '' : ` [${key}]`}`),
  });
  const adapter = new CodexConversationAdapter({
    appServer: appServer as unknown as AppServer,
    runner: runner as unknown as AppServerRunner,
    store: store as unknown as ConversationPorts['store'],
    sessionByNativeId: store.sessions.sessionByNativeId,
    sink,
    now: () => now,
    log: (line, level) => (logs.push(line), level === 'warn' && warnings.push(line)),
    viewChanged: () => changed++,
    permissionEnded: (sessionId, request, end) => ended.push([sessionId, request, end]),
    modelSwitched: (...args) => switched.push(args),
  });
  const message = (id: string, patch: Partial<ConversationMessage> = {}): ConversationMessage => {
    const added = { id, sessionId: 's1', delivery: 'open', pastedAt: null, provisional: true, ...patch } as ConversationMessage;

    messages.set(id, added);
    return added;
  };
  const send = (session: Session, sent: ConversationMessage, text: string, guard: { check?: () => string | null; command?: boolean; blocked?: () => MessageHold | null; switch?: ModelSwitch } = {}) =>
    new Promise<DeliveryOutcome>((done) =>
      adapter.send(session, sent, text, done, {
        check: guard.check ?? (() => null),
        reserve: async () => ({ current: () => true, release: () => {} }),
        ...(guard.command === undefined ? {} : { command: guard.command }),
        ...(guard.blocked === undefined ? {} : { blocked: guard.blocked }),
        ...(guard.switch === undefined ? {} : { switch: guard.switch }),
      }),
    );

  /** The connection is lost, and a new one has the ID `next`. */
  const reconnect = (next: string) => {
    appServer.connection = '';
    appServer.generation++;
    lose();
    appServer.connection = next;
  };

  return { adapter, permissions: adapter.permissions, appServer, runner, stored, messages, written, known, pruned, logs, warnings, message, send, ended, switched, reconnect, changed: () => changed, emit: (event: Json) => receive(event), turns: (value: Json[]) => (turns = value), advance: (ms: number) => (now += ms) };
}

const userItem = (recorded.user['params'] as Json)['item'] as Json;
const guard: ResolveGuard = { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) };
const replyItem = (recorded.reply['params'] as Json)['item'] as Json;

describe("Codex's conversation adapter", () => {
  it('asks Codex on each open whether it still has an ended thread, and takes only a refusal about the thread as gone', async () => {
    const ended = thread({ state: 'ended' });
    const c = setup([ended]);
    const open = async (error: Error | null) => {
      const before = c.changed();

      if (error !== null) {
        c.runner.hasTurns.mockRejectedValueOnce(error);
        c.runner.history.mockRejectedValueOnce(error);
      }
      c.adapter.readEnded(ended);
      await new Promise((resolve) => setImmediate(resolve));

      return [c.adapter.gone(ended), c.changed() - before];
    };

    expect(await open(null)).toEqual([false, 0]);
    // Codex CLI 0.180.0's refusal once the rollout is deleted, and its answer for a thread it does not know.
    expect(await open(new AppServerError('invalid paginated history lineage for thread-1: missing source rollout', true))).toEqual([true, 1]);
    expect(await open(new AppServerError('The connection to Codex closed.'))).toEqual([true, 0]);
    expect(await open(null)).toEqual([false, 1]);
    expect(await open(new AppServerError('The connection to Codex closed.'))).toEqual([false, 0]);
    expect(await open(new AppServerError('thread not loaded: thread-1', true))).toEqual([true, 1]);
  });

  it('passes over the history items retention deleted, but not a message the server sent, and gives the whole record when asked', async () => {
    const c = setup();
    const item = (id: string, type: string, extra: Json = {}): Json => ({ id, type, ...(type === 'userMessage' ? { content: [{ type: 'text', text: id }] } : { text: id }), ...extra });

    c.turns([{ startedAt: 2, items: [item('u1', 'userMessage'), item('a1', 'agentMessage', { phase: 'commentary' }), item('u2', 'userMessage', { clientId: 'm-1' }), item('a2', 'agentMessage')] }]);
    c.message('m-1', { delivery: 'uncertain' });
    c.pruned.items = 3;
    await c.adapter.poll([thread()]);
    expect(c.written).toEqual(['s1 message u2 m-1 u2', 's1 reply a2 a2']);
    expect(await c.adapter.record(thread())).toEqual([
      { type: 'message', nativeId: 'u1', text: 'u1', at: 2_000 },
      { type: 'reply', nativeId: 'a1', text: 'a1', at: 2_000, aside: true },
      { type: 'message', nativeId: 'u2', text: 'u2', at: 2_000 },
      { type: 'reply', nativeId: 'a2', text: 'a2', at: 2_000, aside: false },
    ]);
    c.runner.history.mockRejectedValueOnce(new AppServerError('no rollout found for thread id thread-1', true));
    expect(await c.adapter.record(thread())).toBeNull();
    c.runner.history.mockRejectedValueOnce(new AppServerError('The connection to Codex closed.'));
    await expect(c.adapter.record(thread())).rejects.toThrow('closed');
  });

  it("serves app-server threads, takes a dictated message's text as written, and offers /compact and the enabled skills after a poll", async () => {
    const c = setup();

    c.appServer.request.mockImplementation(async (method) => (method === 'skills/list' ? { data: [{ skills: [{ name: 'review', description: 'Review the change', path: 'D:/skills/review', enabled: true }, { name: 'off', path: 'D:/skills/off', enabled: false }] }] } : {}));
    expect(c.adapter.supports(thread())).toBe(true);
    expect(c.adapter.supports(thread({ harnessRecord: null }))).toBe(false);
    await c.adapter.poll([thread()]);
    expect(c.adapter.commands(thread())).toEqual([{ name: 'compact', description: 'Compact the conversation' }, { name: 'review', description: 'Review the change' }]);
  });

  it('knows a thread\'s approvals once a poll followed it, and a starting, ended or unthreaded session\'s at once', async () => {
    const c = setup();
    const ready = c.adapter.permissions!.ready!;

    expect(ready(thread())).toBe(false);
    expect([ready(thread({ state: 'starting' })), ready(thread({ state: 'ended' })), ready(thread({ nativeSessionId: null }))]).toEqual([true, true, true]);
    await c.adapter.poll([thread()]);
    expect(ready(thread())).toBe(true);
    // A new launch is another subscription, followed again.
    expect(ready(thread({ launchId: 'launch-2' }))).toBe(false);
  });

  it("imports a followed thread's history once through its sink, a commentary message as an aside, and skips a thread that is starting, ended, releasing or has none", async () => {
    const c = setup([thread(), thread({ id: 's2', nativeSessionId: null }), thread({ id: 's3', nativeSessionId: 'thread-3', state: 'starting' }), thread({ id: 's4', nativeSessionId: 'thread-4', state: 'ended' }), thread({ id: 's5', nativeSessionId: 'thread-5', releasing: true })]);

    c.runner.follow.mockResolvedValue({ name: 'Investigate startup failure', status: { type: 'idle' } });
    c.turns([{ startedAt: 1, items: [userItem, { ...replyItem, id: 'native-progress', text: 'Running the sleep.', phase: 'commentary' }, replyItem] }]);
    await c.adapter.poll([...c.stored.values()]);
    await c.adapter.poll([...c.stored.values()]);

    expect(c.runner.follow).toHaveBeenCalledTimes(1);
    expect(c.written).toEqual(['s1 message native-message client-1 Run Start-Sleep -Seconds 12 in the shell, then reply OSPREY. Do not read any files.', 's1 aside native-progress Running the sleep.', 's1 reply native-reply OSPREY HERON']);
    expect(c.runner.restoreInstructions).toHaveBeenCalledTimes(1);
  });

  it('notes a compaction in its place, live or from the history under one key, but not one whose next entry an earlier server stored', async () => {
    // As codex-cli 0.179.0 sends it, live and in the thread's history.
    const compaction = { type: 'contextCompaction', id: '01a2a128-9292-7251-8eab-c2b8413ad118', startedAtMs: 1798000120466, completedAtMs: 1798000123853 };
    const note = 's1 note Codex compacted the context. [s1-01a2a128-9292-7251-8eab-c2b8413ad118]';
    const history = [{ startedAt: 1, items: [userItem] }, { startedAt: 2, items: [compaction] }, { startedAt: 3, items: [replyItem] }];
    const c = setup();

    // Heard before the history is read, it waits for the entries before it.
    c.emit({ method: 'item/completed', params: { threadId: 'thread-1', turnId: 't2', item: compaction } });
    expect(c.written).toEqual([]);
    c.turns(history.slice(0, 1));
    await c.adapter.poll([thread()]);
    expect(c.written).toEqual([expect.stringContaining('message native-message'), note]);
    c.emit({ method: 'item/completed', params: { threadId: 'thread-1', turnId: 't3', item: { ...compaction, id: 'next' } } });
    expect(c.written.at(-1)).toBe('s1 note Codex compacted the context. [s1-next]');

    const read = setup();

    read.turns(history);
    await read.adapter.poll([thread()]);
    expect(read.written).toEqual([expect.stringContaining('message native-message'), note, expect.stringContaining('reply native-reply')]);

    const old = setup();

    old.known.add('native-reply');
    old.turns(history);
    await old.adapter.poll([thread()]);
    expect(old.written).not.toContain(note);
  });

  it("notes Codex's retries, one per turn, and its thread warnings, and leaves a failing error to the turn's end", () => {
    const c = setup();
    // ErrorNotification, WarningNotification and GuardianWarningNotification as the 0.177.4 app-server schema declares them.
    const error = (willRetry: boolean, turnId = 'turn-1') => ({ method: 'error', params: { threadId: 'thread-1', turnId, willRetry, error: { message: 'stream disconnected before completion; retrying 1/5', codexErrorInfo: null } } });

    c.emit(error(true));
    c.emit(error(true));
    c.emit(error(false));
    c.emit({ method: 'warning', params: { threadId: 'thread-1', message: 'Model metadata not found; defaulting to fallback.' } });
    c.emit({ method: 'warning', params: { threadId: 'thread-1', message: 'Model metadata not found; defaulting to fallback.' } });
    c.emit({ method: 'warning', params: { threadId: null, message: 'A config warning for no thread.' } });
    c.emit({ method: 'guardianWarning', params: { threadId: 'thread-1', message: 'Command looks destructive.' } });
    // An approval by Codex's automatic review is no warning.
    c.emit({ method: 'guardianWarning', params: { threadId: 'thread-1', message: 'Automatic approval review approved (risk: low, authorization: high): A read-only check.' } });

    // Each note's key: a second retry of the turn, or a warning repeated in the launch, is written under the first one's, which the log keeps once.
    expect(c.written.map((line) => line.replace(/-launch-1-[0-9a-f]{16}\]$/, '-launch-1-<hash>]'))).toEqual([
      's1 note Codex is retrying: stream disconnected before completion; retrying 1/5 [s1-retry-turn-1]',
      's1 note Codex is retrying: stream disconnected before completion; retrying 1/5 [s1-retry-turn-1]',
      's1 note Codex warns: Model metadata not found; defaulting to fallback. [s1-launch-1-<hash>]',
      's1 note Codex warns: Model metadata not found; defaulting to fallback. [s1-launch-1-<hash>]',
      's1 note Codex warns: Command looks destructive. [s1-launch-1-<hash>]',
    ]);
    expect(c.written[2]).toBe(c.written[3]);
    expect(c.written[3]!.slice(-18)).not.toBe(c.written[4]!.slice(-18));
  });

  it('notes an MCP server that failed to start under one key per launch, without its error text, and none that started', () => {
    const c = setup();
    const startup = JSON.parse(readFileSync(new URL('../../test/fixtures/mcp-startup.json', import.meta.url), 'utf8')) as Json[];
    const note = 's1 note Codex could not start the MCP server broken. [s1-launch-1-mcp-broken]';

    // Recorded: the server failed twice in the launch, and the log keeps a key's first note.
    startup.forEach(c.emit);
    expect(c.written).toEqual([note, note]);

    c.stored.set('s1', thread({ launchId: 'launch-2' }));
    c.emit({ method: 'mcpServer/startupStatus/updated', params: { threadId: 'thread-1', name: 'store', status: 'failed', error: 'error sending request for url (https://widgets.example/mcp?key=hunter2)', failureReason: 'reauthenticationRequired' } });
    expect(c.written.slice(2)).toEqual(['s1 note Codex could not start the MCP server store. Sign in to store again. [s1-launch-2-mcp-store]']);
  });

  it("names the model a rerouted turn runs on, beside Codex's own warning, until the session is idle, the turn ends, the launch changes or the connection is lost", () => {
    const c = setup();
    // Built from Codex CLI 0.180.0's ModelReroutedNotification schema: no reroute was recorded.
    const reroute = { method: 'model/rerouted', params: { threadId: 'thread-1', turnId: 'turn-1', fromModel: 'gpt-6.3-astra', toModel: 'gpt-5.2', reason: 'highRiskCyberActivity' } };
    const running = (patch: Partial<Session> = {}) => c.adapter.models.running(thread({ state: 'running', ...patch }))?.model;

    c.emit(reroute);
    expect(c.changed()).toBe(1);
    c.emit({ method: 'warning', params: { threadId: 'thread-1', message: 'Your account was flagged for potentially high-risk cyber activity and this request was routed to gpt-5.2 as a fallback.' } });
    expect(c.written).toEqual([expect.stringContaining('s1 note Codex warns: Your account was flagged for potentially high-risk cyber activity and this request was routed to gpt-5.2 as a fallback. [')]);
    expect([running(), running({ state: 'waiting' }), running({ state: 'idle' }), running({ launchId: 'launch-2' })]).toEqual(['gpt-5.2', 'gpt-5.2', START.model, START.model]);
    c.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
    expect(running()).toBe(START.model);
    expect(c.changed()).toBe(2);
    c.emit(reroute);
    c.reconnect('c2');
    expect(running()).toBe(START.model);
  });

  it('warns while Codex retries the model, until the turn continues or ends, the launch changes or the connection is lost', async () => {
    const session = thread({ state: 'running' });
    const c = setup([session]);
    const emit = (method: string, params: Json) => c.emit({ method, params: { threadId: 'thread-1', ...params } });
    const retry = (willRetry = true) => emit('error', { turnId: 'turn-1', willRetry, error: { message: 'Reconnecting... 2/5' } });
    const fallback = () => emit('warning', { message: 'Falling back from WebSockets to HTTPS transport. stream disconnected before completion: Connection reset without closing handshake' });
    const warning = 'Codex reported an error and is trying again. You can wait or stop the turn.';

    retry(false);
    emit('warning', { message: 'Model metadata not found; defaulting to fallback.' });
    expect(c.adapter.turnWarning(session)).toBeNull();

    retry();
    retry();
    fallback();
    emit('item/started', { item: userItem });
    expect(c.adapter.turnWarning(session)).toBe(warning);
    expect(c.changed()).toBe(1);
    expect(c.adapter.turnWarning({ ...session, launchId: 'launch-2' })).toBeNull();
    // The model's answer can start with a tool call and no text.
    emit('item/started', { item: { type: 'collabAgentToolCall', id: 'call-1' } });
    expect(c.adapter.turnWarning(session)).toBeNull();

    fallback();
    expect(c.adapter.turnWarning(session)).toBe(warning);
    emit('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } });
    expect(c.adapter.turnWarning(session)).toBeNull();
    retry();
    c.reconnect('c2');
    expect(c.adapter.turnWarning(session)).toBeNull();
  });

  it('stores no report credential that a retry or a warning echoes, redacting it before the note is clipped', () => {
    const c = setup();
    const sentinel = `vsc_${'N'.repeat(43)}`;

    c.emit({ method: 'error', params: { threadId: 'thread-1', turnId: 'turn-9', willRetry: true, error: { message: `${'x'.repeat(250)} ${sentinel}`, codexErrorInfo: null } } });
    c.emit({ method: 'warning', params: { threadId: 'thread-1', message: `Bad config value ${sentinel}` } });
    expect(c.written.join('\n')).not.toContain('vsc_N');
    expect(c.written[1]).toContain('Bad config value vsc_[redacted]');
  });

  it('holds a live item back until the thread is followed, then writes it after the history', async () => {
    const c = setup();

    c.emit(recorded.reply);
    expect(c.adapter.pending(thread())).toBe(true);
    expect(c.written).toEqual([]);
    c.turns([{ startedAt: 1, items: [userItem] }]);
    await c.adapter.catchUp(thread());
    expect(c.written.map((line) => line.split(' ').slice(0, 3).join(' '))).toEqual(['s1 message native-message', 's1 reply native-reply']);
    expect(c.adapter.pending(thread())).toBe(false);
  });

  it("reads a thread with no turn yet as empty, and says why a thread it cannot read takes no message, logging that once", async () => {
    const c = setup();

    c.runner.follow.mockRejectedValueOnce(new AppServerError('thread not materialized yet', true));
    await c.adapter.poll([thread()]);
    expect(c.adapter.cannotSend(thread())).toBeNull();

    c.runner.follow.mockRejectedValue(new Error('closed'));
    c.advance(6_000);
    await c.adapter.poll([thread()]);
    c.advance(6_000);
    await c.adapter.poll([thread()]);
    expect(c.adapter.cannotSend(thread())).toBe('Codex conversation unavailable: Error: closed');
    expect(c.logs).toEqual(['Codex conversation unavailable: Error: closed']);
  });

  it("lists a question of the current connection, answers it with a valid answer only, drops it once resolved, and leaves other requests to the terminal", async () => {
    const c = setup();

    c.emit(recorded.question);
    c.emit({ ...elicitations.form, id: 5 });
    c.emit({ method: 'item/permissions/requestApproval', id: 6, params: { threadId: 'thread-1', reason: 'Read outside the workspace', permissions: { read: ['D:/elsewhere'] } } });
    const [question, other, permissions] = c.adapter.requests(thread());

    expect([question?.id, other?.kind, permissions?.kind]).toEqual(['c1:0', 'unsupported', 'unsupported']);
    expect(permissions?.title).toBe('Read outside the workspace\n\n{"read":["D:/elsewhere"]}');
    await expect(c.adapter.answer(thread(), question!.id, {})).rejects.toThrow('Answer every question.');
    await expect(c.adapter.answer(thread(), other!.id, 'x')).rejects.toThrow('Answer this Codex request in its terminal.');

    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 5 } });
    expect(c.adapter.requests(thread()).map((one) => one.id)).toEqual([question!.id, permissions!.id]);
    c.reconnect('c2');
    expect(c.adapter.requests(thread())).toEqual([]);
    expect(c.changed()).toBeGreaterThan(0);
  });

  it("names the MCP server, what it asks and the page it wants opened on the request's card", () => {
    const c = setup();

    c.emit(elicitations.form);
    c.emit(elicitations.url);
    // The schema's verification request, which was not recorded.
    c.emit({ method: 'mcpServer/elicitation/request', id: 9, params: { threadId: 'thread-1', turnId: null, serverName: 'bank', mode: 'openai/userVerification', title: 'Confirm the payment', description: 'Use your security key.', challenge: 'c' } });
    expect(c.adapter.requests(thread()).map((one) => one.title)).toEqual([
      'widgets asks: Which size of widget?',
      'widgets asks: Sign in to the widget store.\n\nhttps://widgets.example/sign-in?state=1',
      'bank asks: Confirm the payment\nUse your security key.',
    ]);
  });

  it.each([
    ['an MCP server asks', elicitations.form],
    ['Codex asks for permissions', { method: 'item/permissions/requestApproval', id: 6, params: { threadId: 'thread-1', reason: 'Read outside the workspace' } }],
  ])('shows no approval it cannot see, and holds no message, once %s, which Codex reports as waiting on an approval', (_name, request) => {
    const c = setup();
    const waiting = thread({ state: 'waiting', stateDetail: 'permission-prompt', stateAt: 7 });

    c.emit(request);
    expect(c.adapter.requests(waiting)).toHaveLength(1);
    expect(c.permissions.open(waiting)).toEqual([]);
    expect(c.permissions.blocker(waiting)).toBeNull();
  });

  it('never answers a request of a thread no session has, which another client may answer, logging it once at warn without its params, and keeps a Console card for one a session shows', () => {
    const c = setup([thread(), thread({ id: 's2', nativeSessionId: 'thread-2', state: 'ended' })]);

    c.emit({ method: 'account/chatgptAuthTokens/refresh', id: 7, params: { reason: 'unauthorized' } });
    c.emit({ method: 'item/commandExecution/requestApproval', id: 8, params: { threadId: 'thread-child', command: 'secret' } });
    c.emit({ method: 'item/commandExecution/requestApproval', id: 9, params: { threadId: 'thread-child', command: 'secret' } });
    c.emit({ method: 'item/tool/call', id: 10, params: { threadId: 'thread-2', tool: 't' } });
    c.emit({ method: 'item/tool/call', id: 11, params: { threadId: 'thread-1', tool: 't' } });

    expect(c.appServer.respond).not.toHaveBeenCalled();
    expect(c.warnings).toEqual([
      expect.stringMatching(/^Codex .* sent request account\/chatgptAuthTokens\/refresh for no thread, which no session shows; Volant Code leaves it to Codex's other clients$/),
      expect.stringMatching(/^Codex .* sent request item\/commandExecution\/requestApproval for thread thread-child, which no session shows; Volant Code leaves it to Codex's other clients$/),
    ]);
    expect(c.adapter.requests(thread()).map((one) => one.kind)).toEqual(['unsupported']);
  });

  it("shows a recorded command approval as a card with Allow once, its execpolicy amendment as a lasting rule, and Deny and stop", async () => {
    const c = setup();

    c.emit(approvals.command);
    expect(c.adapter.requests(thread())).toEqual([]);
    expect(c.permissions.open(thread())).toEqual([{
      id: 'c1:0',
      tool: 'Shell',
      summary: 'echo c1 > c1.txt',
      detail: `${String((approvals.command['params'] as Json)['command'])}\nin D:\\git\\widgets`,
      asker: { kind: 'main' },
      why: null,
      since: 1_000,
      expires: null,
      decisions: [
        { id: 'd0', kind: 'allow-once', label: 'Allow once' },
        { id: 'd1', kind: 'allow-always', label: "Allow commands that start with `C:\\Users\\operator\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe` `-Command` `echo c1 > c1.txt` (saved in Codex's rules)" },
        { id: 'd2', kind: 'deny', label: 'Deny and stop' },
      ],
      more: false,
      notNow: null,
    }]);
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:0' });

    // The amendment object goes back unchanged.
    expect(await c.permissions.answer(thread(), 'c1:0', { decision: 'd1' }, 'Phone', guard)).toBeUndefined();
    expect(c.appServer.respond).toHaveBeenCalledWith(0, { decision: ((approvals.command['params'] as Json)['availableDecisions'] as unknown[])[1] });
    expect(c.ended.map(([, request, end]) => [request.id, end])).toEqual([['c1:0', { how: 'answered', kind: 'allow-always', from: 'Phone' }]]);
    // The resolved notice that follows this server's own answer ends nothing more.
    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 0 } });
    expect(c.ended).toHaveLength(1);
    expect(c.permissions.open(thread())).toEqual([]);
  });

  it('offers only the entries it knows: never decline, a session grant on a command, an inherited name or a network amendment', async () => {
    const c = setup();
    const card = (method: string, availableDecisions: unknown, id: number) => {
      c.emit({ method, id, params: { threadId: 'thread-1', command: 'npm test', availableDecisions } });
      return c.permissions.open(thread()).find((one) => one.id === `c1:${id}`)!;
    };

    const command = card('item/commandExecution/requestApproval', ['accept', 'acceptForSession', 'decline', 'cancel', 'later', { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'x', action: 'allow' } } }], 4);

    expect(command.decisions.map((one) => [one.id, one.label])).toEqual([['d0', 'Allow once'], ['d3', 'Deny and stop']]);
    expect(command.more).toBe(true);
    for (const hidden of ['d1', 'd2', 'd4', 'd5', 'accept']) await expect(c.permissions.answer(thread(), command.id, { decision: hidden }, 'Phone', guard)).rejects.toThrow('Choose one of the offered answers.');
    await expect(c.permissions.answer(thread(), command.id, { decision: 'd3', reason: 'No.' }, 'Phone', guard)).rejects.toThrow('You cannot add a reason to "Deny and stop".');

    const named = card('item/fileChange/requestApproval', [{ acceptForSession: { scope: 'a' } }, 'toString', 'cancel'], 7);

    expect(named.decisions.map((one) => one.id)).toEqual(['d2']);
    expect(card('item/fileChange/requestApproval', {}, 8)).toMatchObject({ decisions: [], notNow: 'Volant Code cannot answer this approval. Answer in the Console.' });
    expect(c.appServer.respond).not.toHaveBeenCalled();
  });

  it('offers a recorded file change, which carries no decisions, Allow once, Allow these files for this session and Deny and stop, with its diff', async () => {
    const c = setup();

    c.emit(approvals.fileChangeStarted);
    c.emit(approvals.fileChange);
    const [change] = c.permissions.open(thread());

    expect(change).toMatchObject({ tool: 'Edit', summary: 'D:\\git\\widgets\\c4.txt', detail: 'D:\\git\\widgets\\c4.txt\nhi\n', decisions: [{ id: 'd0', kind: 'allow-once', label: 'Allow once' }, { id: 'd1', kind: 'allow-always', label: 'Allow these files for this session' }, { id: 'd2', kind: 'deny', label: 'Deny and stop' }] });
    await c.permissions.answer(thread(), change!.id, { decision: 'd1' }, 'Phone', guard);
    expect(c.appServer.respond).toHaveBeenCalledWith(2, { decision: 'acceptForSession' });
  });

  it("keeps a file change's diffs only while its item runs: released when the item or its turn completes, the connection is lost or the session ends", async () => {
    const started = approvals.fileChangeStarted['params'] as Json;
    const itemId = String((started['item'] as Json)['id']);
    const turnId = String(started['turnId']);
    /** The file change approval's card on a fresh connection's request ID, which shows the item's diffs while the adapter keeps them. */
    const card = (c: ReturnType<typeof setup>, id: number, session = thread()) => {
      c.emit({ ...approvals.fileChange, id });
      return c.permissions.open(session).find((one) => one.id === `${c.appServer.connection}:${id}`);
    };
    const shown = { summary: 'D:\\git\\widgets\\c4.txt', detail: 'D:\\git\\widgets\\c4.txt\nhi\n' };
    const unknown = { summary: 'files', detail: null };

    // A file change with no approval, completed in an earlier turn, then one whose turn completed without its item's own completion.
    const items = setup();

    items.emit(approvals.fileChangeStarted);
    items.emit({ method: 'item/completed', params: { threadId: 'thread-1', turnId, item: { id: itemId, type: 'fileChange', status: 'completed' } } });
    expect(card(items, 10)).toMatchObject(unknown);
    items.emit(approvals.fileChangeStarted);
    expect(card(items, 11)).toMatchObject(shown);
    items.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'another-turn', status: 'completed' } } });
    expect(card(items, 12)).toMatchObject(shown);
    items.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: turnId, status: 'completed' } } });
    expect(card(items, 13)).toMatchObject(unknown);

    // A lost connection: the new connection starts the item again.
    const lost = setup();

    lost.emit(approvals.fileChangeStarted);
    lost.reconnect('c2');
    expect(card(lost, 2)).toMatchObject(unknown);

    // The session ended, seen at the next poll.
    const ended = setup();

    ended.emit(approvals.fileChangeStarted);
    ended.stored.set('s1', thread({ state: 'ended' }));
    await ended.adapter.poll([]);
    ended.stored.set('s1', thread());
    expect(card(ended, 2)).toMatchObject(unknown);

    // The session ended and resumed under another launch between polls: the poll that first sees the new launch releases the old one's.
    const resumed = setup();

    resumed.emit(approvals.fileChangeStarted);
    resumed.stored.set('s1', thread({ launchId: 'launch-2' }));
    // Its approval before that poll does not show the earlier launch's diff either.
    expect(card(resumed, 3, thread({ launchId: 'launch-2' }))).toMatchObject(unknown);
    await resumed.adapter.poll([thread({ launchId: 'launch-2' })]);
    expect(card(resumed, 2, thread({ launchId: 'launch-2' }))).toMatchObject(unknown);
  });

  it("ends an approval another client answered, and refuses a page of an older build's answer", async () => {
    const c = setup();

    c.emit(approvals.command);
    await expect(c.adapter.answer(thread(), '1:0', 'd0')).rejects.toThrow('Reload the page to answer.');
    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 0 } });
    expect(c.permissions.open(thread())).toEqual([]);
    expect(c.ended.map(([, request, end]) => [request.id, end])).toEqual([['c1:0', { how: 'answered-elsewhere', where: 'another client' }]]);
    expect(c.appServer.respond).not.toHaveBeenCalled();
  });

  it("holds messages after Deny and stop until its turn completed, in S6's order and spacing", async () => {
    const c = setup();
    const turnId = String((approvals.command['params'] as Json)['turnId']);

    c.emit(approvals.command);
    await c.permissions.answer(thread(), 'c1:0', { decision: 'd2' }, 'Desktop', guard);
    expect(c.appServer.respond).toHaveBeenCalledWith(0, { decision: 'cancel' });
    expect(c.permissions.open(thread())).toEqual([]);
    // S6: `serverRequest/resolved`, then about 350 ms later `turn/completed` with status interrupted.
    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 0 } });
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:0' });
    c.advance(350);
    c.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'another-turn', status: 'completed' } } });
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:0' });
    c.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: turnId, status: 'interrupted' } } });
    expect(c.permissions.blocker(thread())).toBeNull();
    expect(c.ended.map(([, , end]) => end)).toEqual([{ how: 'answered', kind: 'deny', from: 'Desktop' }]);
  });

  it('after a lost connection, ends its approvals gone, never reuses their IDs, shows one uncertain card while Codex waits, and settles a Deny and stop by a read of the thread', async () => {
    const c = setup();
    const waiting = thread({ state: 'waiting', stateDetail: 'permission-prompt' });

    c.emit(approvals.fileChange);
    c.emit({ ...approvals.command, id: 1 });
    await c.permissions.answer(waiting, 'c1:1', { decision: 'd2' }, 'Phone', guard);
    c.reconnect('c2');
    expect(c.ended.map(([, request, end]) => [request.id, end])).toEqual([
      ['c1:1', { how: 'answered', kind: 'deny', from: 'Phone' }],
      ['c1:2', { how: 'gone', why: "The connection to Codex was lost." }],
    ]);

    // Codex still waits on the file change, which this server can no longer see.
    const unseen = `unseen:launch-1:${String(waiting.stateAt)}`;

    expect(c.permissions.open(waiting)).toEqual([expect.objectContaining({ id: unseen, decisions: [], notNow: 'Codex is waiting for an approval. Volant Code cannot show the approval, because the Codex app-server restarted. Answer the approval in the Console.' })]);
    expect(c.permissions.blocker(waiting)).toEqual({ requestId: unseen });
    await expect(c.permissions.answer(waiting, unseen, { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('This prompt has changed. Answer the card again.');

    // The new connection's request 2 is another request.
    c.emit(approvals.fileChange);
    expect(c.permissions.open(waiting).map((one) => one.id)).toEqual(['c2:2']);
    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 2 } });
    expect(c.permissions.open(thread({ state: 'running' }))).toEqual([]);

    // The canceled turn's end may have come while no connection heard it: a read of the thread settles it.
    const turnId = String((approvals.command['params'] as Json)['turnId']);

    c.turns([{ id: turnId, status: 'inProgress' }]);
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:1' });
    await vi.waitFor(() => expect(c.runner.history).toHaveBeenCalledTimes(1));
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:1' });
    c.turns([{ id: turnId, status: 'interrupted' }]);
    c.advance(5_000);
    c.permissions.blocker(thread());
    await vi.waitFor(() => expect(c.permissions.blocker(thread())).toBeNull());
  });

  it("after a lost connection, releases a Deny and stop's hold on its own turn's end, whatever other turn runs, and keeps it while the read does not show that turn", async () => {
    const c = setup();
    const turnId = String((approvals.command['params'] as Json)['turnId']);
    /** Reads the thread again once the next read is due, and waits for it. */
    const read = async () => {
      const reads = c.runner.history.mock.calls.length;

      c.advance(5_000);
      c.permissions.blocker(thread());
      await vi.waitFor(() => expect(c.runner.history).toHaveBeenCalledTimes(reads + 1));
      await Promise.resolve();
    };

    c.emit(approvals.command);
    await c.permissions.answer(thread(), 'c1:0', { decision: 'd2' }, 'Phone', guard);
    c.reconnect('c2');

    // A thread not materialized reads as no turns: the canceled turn's end is unknown, so the hold stays.
    c.turns([]);
    await read();
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:0' });
    expect(c.logs).toHaveLength(1);
    // A status Volant Code does not know is unknown too, and logged no more.
    c.turns([{ id: turnId, status: 'paused' }]);
    await read();
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:0' });
    expect(c.logs).toHaveLength(1);

    // Its turn alone running holds; a turn of another client running after it ended does not.
    c.turns([{ id: turnId, status: 'inProgress' }]);
    await read();
    expect(c.permissions.blocker(thread())).toEqual({ requestId: 'c1:0' });
    c.turns([{ id: turnId, status: 'interrupted' }, { id: 'another-client-turn', status: 'inProgress' }]);
    await read();
    expect(c.permissions.blocker(thread())).toBeNull();
    expect(c.logs).toHaveLength(1);
  });

  it('holds messages with one uncertain card, under one ID for the wait, while Codex waits on an approval no current connection brought: after a start, while disconnected and after a reconnect', () => {
    const c = setup();
    const waiting = thread({ state: 'waiting', stateDetail: 'permission-prompt', stateAt: 7 });

    expect(c.permissions.blocker(waiting)).toEqual({ requestId: 'unseen:launch-1:7' });
    expect(c.permissions.open(thread({ state: 'running' }))).toEqual([]);

    // An approval on the current connection is the card; once answered, the wait the stored state still shows is not an unseen one.
    c.emit(approvals.command);
    expect(c.permissions.open(waiting).map((one) => one.id)).toEqual(['c1:0']);
    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 0 } });
    expect(c.permissions.open(waiting)).toEqual([]);

    // Lost before an approval came: while disconnected and on the next connection until Codex sends it again, the wait is held.
    c.appServer.connection = '';
    expect(c.permissions.blocker(waiting)).toEqual({ requestId: 'unseen:launch-1:7' });
    c.appServer.connection = 'c2';
    expect(c.permissions.blocker(waiting)).toEqual({ requestId: 'unseen:launch-1:7' });
    c.emit(approvals.command);
    expect(c.permissions.open(waiting).map((one) => one.id)).toEqual(['c2:0']);
  });

  it("ends an approval of a launch that no longer runs at the next poll, and neither shows nor answers it for the next launch", async () => {
    const c = setup();

    c.emit(approvals.command);
    c.stored.set('s1', thread({ launchId: 'launch-2' }));
    expect(c.permissions.open(thread({ launchId: 'launch-2' }))).toEqual([]);
    expect(c.permissions.blocker(thread({ launchId: 'launch-2' }))).toBeNull();
    await expect(c.permissions.answer(thread({ launchId: 'launch-2' }), 'c1:0', { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('This prompt has changed. Answer the card again.');
    await c.adapter.poll([thread({ launchId: 'launch-2' })]);
    expect(c.ended.map(([, request, end]) => [request.id, end])).toEqual([['c1:0', { how: 'gone', why: 'The session was launched again.' }]]);
    await c.adapter.poll([thread({ launchId: 'launch-2' })]);
    expect(c.ended).toHaveLength(1);
  });

  it('settles an answer by what came while it was sent: a turn completed or a lost connection, each ending it once', async () => {
    const turnId = String((approvals.command['params'] as Json)['turnId']);
    // Deny and stop's turn completed while the cancel was sent: the hold ends with it.
    const completed = setup();

    completed.emit(approvals.command);
    completed.appServer.respond.mockImplementationOnce(async () => completed.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: turnId, status: 'interrupted' } } }));
    await completed.permissions.answer(thread(), 'c1:0', { decision: 'd2' }, 'Phone', guard);
    expect(completed.permissions.blocker(thread())).toBeNull();

    // The connection lost while the answer was sent, which then went: answered once, never also gone.
    const lost = setup();

    lost.emit(approvals.command);
    lost.appServer.respond.mockImplementationOnce(async () => lost.reconnect('c2'));
    await lost.permissions.answer(thread(), 'c1:0', { decision: 'd0' }, 'Phone', guard);
    expect(lost.ended.map(([, , end]) => end)).toEqual([{ how: 'answered', kind: 'allow-once', from: 'Phone' }]);
  });

  it('labels an amendment by each token, so a token with a space reads apart from two, and offers none it cannot show', () => {
    const c = setup();
    const label = (tokens: string[], id: number) => {
      c.emit({ method: 'item/commandExecution/requestApproval', id, params: { threadId: 'thread-1', command: 'x', availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: tokens } }, 'cancel'] } });
      return c.permissions.open(thread()).find((one) => one.id === `c1:${id}`)!.decisions.find((one) => one.kind === 'allow-always')?.label;
    };

    expect(label(['echo', 'a b'], 1)).toBe("Allow commands that start with `echo` `a b` (saved in Codex's rules)");
    expect(label(['echo', 'a', 'b'], 2)).toBe("Allow commands that start with `echo` `a` `b` (saved in Codex's rules)");
    expect(label(['echo', '`pwd`'], 3)).toBeUndefined();
  });

  it('reopens an approval whose answer was not sent, and leaves one whose answer may have reached Codex unanswerable', async () => {
    const c = setup();

    c.emit(approvals.command);
    c.appServer.respond.mockRejectedValueOnce(new AppServerError('Codex disconnected. Open the pending request again.', false, true));
    await expect(c.permissions.answer(thread(), 'c1:0', { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('Codex disconnected');
    expect(c.permissions.open(thread())[0]).toMatchObject({ notNow: null, decisions: expect.arrayContaining([expect.objectContaining({ id: 'd0' })]) });

    c.appServer.respond.mockRejectedValueOnce(new Error('socket hung up'));
    await expect(c.permissions.answer(thread(), 'c1:0', { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('socket hung up');
    expect(c.permissions.open(thread())[0]).toMatchObject({ decisions: [], notNow: 'It is not known whether Codex got the answer. Answer in the Console.' });
    await expect(c.permissions.answer(thread(), 'c1:0', { decision: 'd0' }, 'Phone', { ...guard })).rejects.toThrow('It is not known whether Codex got the answer');
    expect(c.ended).toEqual([]);
  });

  it('ignores a previous launch and settings that predate a confirmed permission change', async () => {
    const c = setup();
    await c.adapter.catchUp(thread());
    const report = (type: string, approvalPolicy = 'never', approvalsReviewer = 'user', networkAccess = approvalsReviewer === 'auto_review') => c.emit({ method: 'thread/settings/updated', params: { threadId: 'thread-1', threadSettings: { approvalPolicy, approvalsReviewer, sandboxPolicy: { type, networkAccess } } } });
    const permissions = c.adapter.permissionsConfig;
    report('workspaceWrite', 'on-request');
    expect(permissions.current!(thread())).toBe('acceptEdits');
    // Accept edits has no network access, so the same approvals with it on are no mode.
    report('workspaceWrite', 'on-request', 'user', true);
    expect(permissions.current!(thread())).toBe('Custom');
    expect(permissions.current!({ ...thread(), launchId: 'other' })).toBeNull();
    await permissions.switch(thread(), 'bypassPermissions', () => null);
    expect(permissions.current!(thread())).toBeNull();
    report('dangerFullAccess');
    expect(permissions.current!(thread())).toBe('bypassPermissions');
    c.runner.setPermissionMode.mockImplementationOnce(async () => { report('workspaceWrite', 'on-request', 'auto_review'); });
    await permissions.switch(thread(), 'auto', () => null);
    expect(permissions.current!(thread())).toBe('auto');
    // A thread a retired mode started shows that mode; settings no mode gives, as /permissions makes, are Custom.
    report('workspaceWrite');
    expect(permissions.current!({ ...thread(), permissionMode: 'dontAsk' })).toBe('dontAsk');
    expect(permissions.current!(thread())).toBe('Custom');
  });

  it("notes a settings change made outside Volant Code and its return", async () => {
    const c = setup();

    // A live item counts once the thread is followed.
    await c.adapter.catchUp(thread());
    const settings = (model: string) => ({ method: 'thread/settings/updated', params: { threadId: 'thread-1', threadSettings: { model, effort: 'high', approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'dangerFullAccess' } } } });

    c.emit(settings('gpt-b'));
    c.emit(settings('gpt-a'));

    expect(c.written).toEqual([
      's1 note The session\'s Codex settings changed outside Volant Code: model gpt-b (started with gpt-a). Every later turn uses the changed settings, also for messages you send from Volant Code.',
      's1 note The session\'s Codex settings are back to those Volant Code started it with.',
    ]);
  });

  it('sends a message given while the session started to the thread its start confirmed since, and none while it has no thread yet', async () => {
    const c = setup([thread({ nativeSessionId: null, state: 'starting' })]);
    const starting = thread({ nativeSessionId: null, state: 'starting' });

    expect(await c.send(starting, c.message('m1'), 'hello')).toEqual({ delivery: 'not-sent', error: 'The session has not started its Codex thread yet.' });
    expect(c.runner.send).not.toHaveBeenCalled();

    // The start confirmed its thread after the message took the session as it was.
    const c2 = setup([thread({ nativeSessionId: 'thread-9' })]);

    expect(await c2.send(starting, c2.message('m2'), 'hello')).toEqual({ delivery: 'sent' });
    expect(c2.runner.send).toHaveBeenLastCalledWith('thread-9', 'm2', 'hello', [], undefined, expect.any(Function));
  });

  it('sends a message by its ID, a skill as its attachment and /compact as a compaction, and refuses an unknown skill or a releasing session', async () => {
    const c = setup();

    c.appServer.request.mockImplementation(async (method) => (method === 'skills/list' ? { data: [{ skills: [{ name: 'review', path: 'D:/skills/review', enabled: true }] }] } : {}));
    await c.adapter.poll([thread()]);

    expect(await c.send(thread(), c.message('m1'), 'hello')).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm1', 'hello', [], undefined, expect.any(Function));
    expect(c.messages.get('m1')?.pastedAt).toBe(1_000);
    expect(await c.send(thread(), c.message('m2'), '/review the diff', { command: true })).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm2', '$review the diff', [{ type: 'skill', name: 'review', path: 'D:/skills/review' }], undefined, expect.any(Function));
    expect(await c.send(thread(), c.message('m3'), '/compact', { command: true })).toEqual({ delivery: 'sent' });
    expect(c.appServer.request).toHaveBeenLastCalledWith('thread/compact/start', { threadId: 'thread-1' }, expect.any(Function));
    expect(c.messages.get('m3')?.provisional).toBe(false);
    expect(await c.send(thread(), c.message('m4'), '/nope', { command: true })).toEqual({ delivery: 'not-sent', error: 'Codex does not offer /nope in this session.' });
    expect(await c.send(thread(), c.message('m5'), 'hi', { check: () => 'Session ended.' })).toEqual({ delivery: 'not-sent', error: 'Session ended.' });
    c.stored.set('s1', thread({ releasing: true }));
    expect(await c.send(thread(), c.message('m6'), 'hi')).toEqual({ delivery: 'not-sent', error: 'This session is being released. Open the session again before you send.' });
    expect(c.runner.send).toHaveBeenCalledTimes(2);
  });

  it('lists a resumed session\'s skills before it resolves a skill its poll has not listed yet, and says so when Codex cannot list them', async () => {
    const c = setup();
    let listing: Error | null = new Error('app-server is not connected');

    c.appServer.request.mockImplementation(async (method) => {
      if (method !== 'skills/list') return {};
      if (listing !== null) throw listing;
      return { data: [{ skills: [{ name: 'publish', path: 'D:/skills/publish', enabled: true }] }] };
    });

    expect(await c.send(thread(), c.message('m1'), '/publish pr:1', { command: true })).toEqual({ delivery: 'not-sent', error: 'Codex did not list its skills for /publish: Error: app-server is not connected' });
    listing = null;
    expect(await c.send(thread(), c.message('m2'), '/publish pr:1', { command: true })).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm2', '$publish pr:1', [{ type: 'skill', name: 'publish', path: 'D:/skills/publish' }], undefined, expect.any(Function));
    expect(c.appServer.request.mock.calls.filter(([method]) => method === 'skills/list')).toHaveLength(2);
  });

  it("sends a carried switch with its message's turn/start, records it once sent, and switches nothing on its own", async () => {
    const c = setup();
    const models = c.adapter.models;
    // Standard is sent as no tier (M193).
    const to = { model: { requested: { follow: 'gpt-sol' }, id: 'gpt-6.2-sol' }, effort: 'xhigh', speed: 'standard' };

    expect(models.switches(thread())).toEqual({ model: true, effort: true, speed: true });
    expect(models.switch).toBeUndefined();

    c.runner.send.mockRejectedValueOnce(new AppServerError('Codex refused it.', true));
    expect(await c.send(thread(), c.message('m1'), 'hello', { switch: to })).toEqual({ delivery: 'not-sent', error: 'Codex refused it.' });
    expect(c.switched).toEqual([]);

    expect(await c.send(thread(), c.message('m2'), 'hello', { switch: to })).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm2', 'hello', [], undefined, expect.any(Function), { model: 'gpt-6.2-sol', effort: 'xhigh', serviceTier: null });
    expect(c.switched).toEqual([['s1', 'launch-1', to, null]]);
    // The next message carries nothing.
    expect(await c.send(thread(), c.message('m3'), 'again')).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm3', 'again', [], undefined, expect.any(Function));
  });

  it("refuses a null effort Codex cannot send, and reports what the thread's settings say it runs", async () => {
    const c = setup();
    const models = c.adapter.models;

    expect(await c.send(thread(), c.message('m1'), 'hello', { switch: { effort: null } })).toEqual({ delivery: 'not-sent', error: 'Codex cannot clear the effort. Choose an effort.' });
    expect(c.runner.send).not.toHaveBeenCalled();
    expect(models.running(thread())).toMatchObject({ model: 'gpt-a', effort: null });
    c.emit({ method: 'thread/settings/updated', params: { threadId: 'thread-1', threadSettings: { model: 'gpt-b', effort: 'high', serviceTier: 'default', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } } } });
    expect(models.running(thread())).toEqual({ model: 'gpt-b', effort: 'high', speed: 'standard' });
  });

  it('holds a message while an approval is open, and when one opens while the connection is awaited, with nothing dispatched or marked pasted', async () => {
    const c = setup();
    const hold: MessageHold = { on: 'permission', requestId: 'c:1' };

    expect(await c.send(thread(), c.message('m1'), 'hello', { blocked: () => hold })).toEqual({ delivery: 'held', hold });
    expect(c.runner.send).not.toHaveBeenCalled();

    // The runner checks again at its dispatch, as the app-server does once its connection is ready; the approval opened meanwhile.
    let open = false;

    c.runner.send.mockImplementationOnce(async (...args: unknown[]) => {
      open = true;
      const why = (args[5] as () => string | null)();
      if (why !== null) throw new AppServerError(why, false, true);
    });
    expect(await c.send(thread(), c.message('m2'), 'hello', { blocked: () => (open ? hold : null) })).toEqual({ delivery: 'held', hold });
    expect(c.messages.get('m2')?.pastedAt).toBeNull();
  });

  it("settles a send whose answer was lost from the thread's history, and leaves it uncertain when the history does not have it", async () => {
    const c = setup();
    const confirmed = { ...userItem, clientId: 'm2' };

    c.runner.send.mockRejectedValueOnce(new AppServerError('Codex refused the turn.', true));
    expect(await c.send(thread(), c.message('m1'), 'hello')).toEqual({ delivery: 'not-sent', error: 'Codex refused the turn.' });

    // The service stores a history item that carries the message's client ID as its delivery.
    c.runner.send.mockRejectedValueOnce(new Error('lost connection'));
    c.runner.history.mockImplementationOnce(async () => {
      c.messages.set('m2', { ...c.messages.get('m2')!, delivery: 'sent' });
      return [{ startedAt: 1, items: [confirmed] }];
    });
    expect(await c.send(thread(), c.message('m2'), 'hello')).toEqual({ delivery: 'sent' });
    expect(c.written).toEqual([`s1 message native-message m2 ${(userItem['content'] as Json[])[0]!['text'] as string}`]);

    c.runner.send.mockRejectedValueOnce(new Error('lost connection'));
    expect(await c.send(thread(), c.message('m3'), 'hello')).toEqual({ delivery: 'uncertain', error: 'Codex did not confirm the message. Volant Code will check Codex\'s history. Check the terminal before you send the message again.' });

    // A message a stopped server left before writing it was never sent; one it may have written is settled the same way.
    const restarted = await new Promise<DeliveryOutcome>((done) => c.adapter.resolve(c.message('m4'), 'x', done, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) }));
    const left = await new Promise<DeliveryOutcome>((done) => c.adapter.resolve(c.message('m5', { pastedAt: 900 }), 'x', done, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) }));

    expect(restarted).toEqual({ delivery: 'not-sent', error: 'The server restarted before sending the message.' });
    expect(left.delivery).toBe('uncertain');
  });
});

describe('a reply Codex is writing', () => {
  /** A reply recorded whole, and one an interrupt cut off, from Codex CLI 0.180.0's app-server (`fixtures/README.md`). */
  const streamed = JSON.parse(readFileSync(new URL('../../test/fixtures/streamed-reply.json', import.meta.url), 'utf8')) as { whole: Json[]; interrupted: Json[] };
  const text = '1. Widgets are small, useful components.\n2. They often display important information.\n3. Some widgets allow quick interactions.\n4. Widgets can simplify everyday tasks.';
  const [started, ...rest] = streamed.whole;
  const deltas = rest.slice(0, -1);
  const completed = rest.at(-1)!;
  /** The interrupted reply up to its interrupt, and the turn's end. */
  const cut = streamed.interrupted.slice(0, -1);
  const turnEnd = streamed.interrupted.at(-1)!;

  /** The adapter with its thread followed. */
  const followed = async () => {
    vi.useFakeTimers();
    const c = setup();

    await c.adapter.poll([thread()]);
    return c;
  };

  afterEach(() => vi.useRealTimers());

  it('shows the text so far once per interval, then the whole reply, and nothing after it', async () => {
    const c = await followed();

    c.emit(started!);
    deltas.slice(0, 3).forEach(c.emit);
    expect(c.written).toEqual([]);
    vi.advanceTimersByTime(PARTIAL_MS);
    expect(c.written).toEqual(['s1 partial reply reply-1 1. Widgets']);
    vi.advanceTimersByTime(PARTIAL_MS * 4);
    expect(c.written).toHaveLength(1);

    deltas.slice(3).forEach(c.emit);
    c.emit(completed);
    vi.advanceTimersByTime(PARTIAL_MS * 4);
    expect(c.written.slice(1)).toEqual([`s1 reply reply-1 ${text}`]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows commentary as an aside while Codex writes it', async () => {
    const c = await followed();
    const params = started!['params'] as Json;

    c.emit({ ...started, params: { ...params, item: { ...(params['item'] as Json), phase: 'commentary' } } });
    c.emit(deltas[0]!);
    vi.advanceTimersByTime(PARTIAL_MS);
    expect(c.written).toEqual(['s1 partial aside reply-1 1']);
  });

  it('settles the shown text of a reply an interrupt cut off, with its last deltas', async () => {
    const c = await followed();

    cut.slice(0, 4).forEach(c.emit);
    vi.advanceTimersByTime(PARTIAL_MS);
    cut.slice(4).forEach(c.emit);
    c.emit(turnEnd);
    const whole = cut.slice(1).map((one) => String((one['params'] as Json)['delta'])).join('');

    expect(c.written.slice(1)).toEqual([`s1 partial reply reply-2 ${whole}`, 's1 settled reply-2']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows no part of a reply whose start it did not hear, or whose thread it does not follow yet', async () => {
    const c = await followed();

    deltas.forEach(c.emit);
    vi.advanceTimersByTime(PARTIAL_MS);
    expect(c.written).toEqual([]);
    c.emit(completed);
    expect(c.written).toEqual([`s1 reply reply-1 ${text}`]);

    const early = setup();

    early.emit(started!);
    deltas.forEach(early.emit);
    vi.advanceTimersByTime(PARTIAL_MS);
    expect(early.written).toEqual([]);
    early.emit(completed);
    await early.adapter.poll([thread()]);
    expect(early.written).toEqual([`s1 reply reply-1 ${text}`]);
  });

  it.each<[string, (c: Awaited<ReturnType<typeof followed>>) => unknown]>([
    ['the connection is lost', (c) => c.reconnect('c2')],
    ['the session ends', (c) => (c.stored.set('s1', thread({ state: 'ended' })), c.adapter.poll([]))],
    ['the session is launched again', (c) => (c.stored.set('s1', thread({ launchId: 'launch-2' })), c.adapter.poll([thread({ launchId: 'launch-2', state: 'starting' })]))],
    ['the server stops', (c) => c.adapter.close()],
  ])('settles the shown text and leaves no timer when %s', async (_name, end) => {
    const c = await followed();

    c.emit(started!);
    c.emit(deltas[0]!);
    vi.advanceTimersByTime(PARTIAL_MS);
    c.emit(deltas[1]!);
    await end(c);
    expect(c.written).toEqual(['s1 partial reply reply-1 1', 's1 partial reply reply-1 1.', 's1 settled reply-1']);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a Codex thread's running turn", () => {
  it('interrupts the running turn and answers once Codex reports it completed; with no running turn it says so', async () => {
    const c = setup([thread({ state: 'running' })]);
    const session = c.stored.get('s1')!;
    const guard = { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) };

    c.turns([{ id: 't1', status: 'completed' }]);
    expect(await c.adapter.interrupt(session, guard)).toBe('No turn is running.');

    c.turns([{ id: 't1', status: 'completed' }, { id: 't2', status: 'inProgress' }]);
    c.appServer.request.mockImplementation(async (method: string) => {
      // Codex completes the turn after it answers the interrupt.
      if (method === 'turn/interrupt') setTimeout(() => c.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 't2', status: 'interrupted' } } }), 0);
      return {};
    });

    expect(await c.adapter.interrupt(session, guard)).toBeNull();
    expect(c.appServer.request).toHaveBeenCalledWith('turn/interrupt', { threadId: 'thread-1', turnId: 't2' }, expect.any(Function));
  });

  it('interrupts nothing once a Stop took the lane, or when the lane refuses it', async () => {
    const c = setup([thread({ state: 'running' })]);
    const session = c.stored.get('s1')!;

    c.turns([{ id: 't2', status: 'inProgress' }]);
    expect(await c.adapter.interrupt(session, { check: () => null, reserve: async () => ({ refused: 'The session is being stopped.' }) })).toBe('The session is being stopped.');
    expect(await c.adapter.interrupt(session, { check: () => null, reserve: async () => ({ current: () => false, release: () => {} }) })).not.toBeNull();
    expect(c.appServer.request).not.toHaveBeenCalledWith('turn/interrupt', expect.anything(), expect.anything());
  });
});

/** App-server tool items in the schema shape of Codex CLI 0.178.0 (`fixtures/README.md`). */
const tools = JSON.parse(readFileSync(new URL('../../test/fixtures/tool-items.json', import.meta.url), 'utf8')) as { commands: [Json, Json]; fileChange: Json; mcp: Json; report: Json; userShell: Json; reasoning: Json };
const [run, read] = tools.commands;
const user = { ...userItem, id: 'u1' };
const update = { ...replyItem, id: 'a1', phase: 'commentary', text: 'The handler reads the whole file.' };
const final = { ...replyItem, id: 'a2', text: 'Done.' };
/** One turn: two commands, an update, a file change, an MCP call, a `report stage` command, a command the operator ran, and the final reply. */
const fullTurn = (status = 'completed'): Json => ({ id: 'turn-1', status, startedAt: 1_797_082_600, items: [user, tools.reasoning, run, read, update, tools.fileChange, tools.mcp, tools.report, tools.userShell, final] });
const started = (item: Json): Json => ({ method: 'item/started', params: { threadId: 'thread-1', turnId: 'turn-1', item, startedAtMs: item['startedAtMs'] } });
const completed = (item: Json): Json => ({ method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item, completedAtMs: item['completedAtMs'] } });
const turnCompleted: Json = { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } };

describe("Codex's tool calls", () => {
  it('labels each tool item as the handoff names it, and leaves out reasoning, the operator’s shell command and Volant Code’s report command', () => {
    expect([run, read, tools.fileChange, tools.mcp, tools.report, tools.userShell, tools.reasoning].map(codexToolLabel)).toEqual([
      'Shell: npm test -- upload',
      'Shell: Get-Content upload.ts',
      'Patch: add D:\\git\\widgets\\c4.txt',
      'docs.search: streaming upload',
      null,
      null,
      null,
    ]);
    expect(codexToolLabel({ type: 'webSearch', id: 'w1', query: 'node stream upload' })).toBe('Web search: node stream upload');
    expect(codexToolLabel({ type: 'imageView', id: 'i1', path: 'file:///C:/shot.png' })).toBe('View image: C:/shot.png');
    expect(codexToolLabel({ type: 'subAgentActivity', id: 's1', kind: 'started', agentPath: 'reviewer', agentThreadId: 't2' })).toBe('Subagent: reviewer');
    expect(codexToolLabel({ type: 'subAgentActivity', id: 's2', kind: 'completed', agentPath: 'reviewer', agentThreadId: 't2' })).toBeNull();
  });

  it('shows the running calls in the turn row until each completes, and none after the turn completes, the launch changes or the connection is lost', () => {
    const c = setup();
    const views = c.changed();

    c.emit(started(user));
    c.emit(started(run));
    c.emit(started(read));
    c.emit(started(tools.report));
    expect(c.adapter.activity(thread())).toBe('Shell: Get-Content upload.ts and 1 more');
    c.emit(completed(read));
    expect(c.adapter.activity(thread())).toBe('Shell: npm test -- upload');
    expect(c.adapter.activity(thread({ launchId: 'launch-2' }))).toBeNull();
    c.emit(turnCompleted);
    expect(c.adapter.activity(thread())).toBeNull();
    expect(c.changed() - views).toBe(4);

    c.emit(started(run));
    c.reconnect('c2');
    expect(c.adapter.activity(thread())).toBeNull();
  });

  it("reads the thread's calls from its history in item order, each after the entry before it, with the stage report's own command", async () => {
    const c = setup();

    c.turns([fullTurn()]);
    expect((await c.adapter.toolCalls(thread()))?.map((call) => [call.after, call.label, call.stage === true])).toEqual([
      ['u1', 'Shell: npm test -- upload', false],
      ['u1', 'Shell: Get-Content upload.ts', false],
      ['a1', 'Patch: add D:\\git\\widgets\\c4.txt', false],
      ['a1', 'docs.search: streaming upload', false],
      ['a1', '', true],
    ]);
    expect((await c.adapter.toolCalls(thread()))?.[0]?.at).toBe(run['startedAtMs']);
    // A command that also does something else is a call before the report.
    c.turns([{ ...fullTurn(), items: [user, { ...tools.report, command: `npm test && ${String(tools.report['command'])}`, commandActions: [] }] }]);
    expect((await c.adapter.toolCalls(thread()))?.map((call) => [/^Shell: npm test && /.test(call.label), call.stage === true])).toEqual([[true, false], [false, true]]);
  });

  it('reads none once Codex no longer has the thread, and fails a read that failed otherwise', async () => {
    const c = setup();

    expect(await c.adapter.toolCalls(thread({ nativeSessionId: null }))).toBeNull();
    c.runner.history.mockRejectedValueOnce(new AppServerError('thread not found: thread-1', true));
    expect(await c.adapter.toolCalls(thread())).toBeNull();
    c.runner.history.mockRejectedValueOnce(new AppServerError('Codex is not connected.', false, true));
    await expect(c.adapter.toolCalls(thread())).rejects.toThrow('not connected');
  });
});

describe('a conversation whose daemon shuts down', () => {
  const RESTARTING = 'Codex is restarting and finishes its running turns first. Try again in a moment.';
  const turn = (...texts: string[]): Json[] => [{ id: 'turn-1', startedAt: 1, items: texts.map((text, nth) => ({ type: 'agentMessage', id: `r${nth}`, text })) }];

  it('stores what its turn writes, says why it takes no message, and joins the thread once a new daemon runs', async () => {
    const running = thread({ state: 'running' });
    const t = setup([running]);

    t.runner.follow.mockRejectedValue(new CodexRestarting(1));
    t.appServer.restarting = true;
    t.turns(turn('Looking.'));
    await t.adapter.poll([running]);
    expect(t.written).toEqual(['s1 reply r0 Looking.']);
    expect(t.adapter.cannotSend(running)).toBe(RESTARTING);
    // Its turn's end first reads the reply written since.
    t.turns(turn('Looking.', 'Done.'));
    expect(t.adapter.pending(running)).toBe(true);
    await t.adapter.catchUp(running);
    expect(t.written).toContain('s1 reply r1 Done.');
    expect(t.adapter.pending(running)).toBe(true);

    t.runner.follow.mockResolvedValue({ status: { type: 'idle' } });
    t.appServer.restarting = false;
    t.advance(5_000);
    await t.adapter.poll([running]);
    expect(t.adapter.cannotSend(running)).toBeNull();
    expect(t.adapter.pending(running)).toBe(false);
  });

  it('reads the last reply on the next daemon, once joined there, when the one its turn ended on exits before it is read', async () => {
    const running = thread({ state: 'running' });
    const t = setup([running]);

    // The daemon exits as it is asked for the history; the next one lists the turn only once the thread is joined.
    t.turns([]);
    t.runner.follow.mockRejectedValueOnce(new CodexRestarting(1)).mockImplementationOnce(async () => {
      t.turns(turn('Done.'));
      return { status: { type: 'idle' } };
    });
    t.runner.history.mockImplementationOnce(async () => {
      t.appServer.generation++;
      throw new AppServerError('The connection to Codex closed.');
    });
    await t.adapter.catchUp(running);
    expect(t.written).toEqual(['s1 reply r0 Done.']);
    expect(t.adapter.pending(running)).toBe(false);
  });

  it('reads no history of the next daemon before the join when the one that refused it is gone already', async () => {
    const running = thread({ state: 'running' });
    const t = setup([running]);

    t.turns([]);
    t.runner.follow
      .mockImplementationOnce(async () => {
        // Replaced after its refusal came and before the caller hears of it.
        t.appServer.generation = 2;
        throw new CodexRestarting(1);
      })
      .mockImplementationOnce(async () => {
        t.turns(turn('Done.'));
        return { status: { type: 'idle' } };
      });
    await t.adapter.catchUp(running);
    expect(t.runner.follow).toHaveBeenCalledTimes(2);
    expect(t.written).toEqual(['s1 reply r0 Done.']);
  });

  it('gives a message back with the reason and records no switch it carried', async () => {
    const t = setup();

    t.runner.send.mockRejectedValue(new CodexRestarting(1));
    expect(await t.send(thread(), t.message('m1'), 'Go on', { switch: { model: { requested: { id: 'gpt-b' }, id: 'gpt-b' } } })).toEqual({ delivery: 'not-sent', error: RESTARTING });
    expect(t.switched).toEqual([]);
  });
});
