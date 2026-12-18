import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session } from '@volant/domain/model';
import type { ConversationPorts, ConversationSink, DeliveryOutcome } from '@volant/domain/contract/conversation';
import type { MessageHold, PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import type { ResolveGuard } from '@volant/domain/contract/conversation';
import { AppServerError } from '../../app-server/appServer.js';
import type { AppServer, Json } from '../../app-server/appServer.js';
import type { AppServerRunner } from '../../app-server/appServerRunner.js';
import { CodexConversationAdapter, codexContext, codexParts } from '../adapter.js';
import { threadRecord } from '../../sessions/record.js';

const recorded = JSON.parse(readFileSync(new URL('../../test/fixtures/app-server.json', import.meta.url), 'utf8')) as { user: Json; reply: Json; question: Json };
/** Approval requests recorded from Codex CLI 0.177.1's app-server (`fixtures/README.md`). */
const approvals = JSON.parse(readFileSync(new URL('../../test/fixtures/approvals.json', import.meta.url), 'utf8')) as { command: Json; fileChangeStarted: Json; fileChange: Json };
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
  const logs: string[] = [];
  const warnings: string[] = [];
  const titles: string[] = [];
  let changed = 0;
  let now = 1_000;
  let receive = (_event: Json): void => {};
  let lose = (): void => {};
  const ended: Array<[string, PermissionRequest, PermissionEnd]> = [];
  const switched: unknown[][] = [];
  const appServer = {
    generation: 1,
    connection: 'c1',
    listen: (listener: (event: Json) => void) => ((receive = listener), () => {}),
    listenLost: (listener: () => void) => ((lose = listener), () => {}),
    request: vi.fn(async (_method: string, _params?: Json, _check?: () => string | null): Promise<Json> => ({ data: [] })),
    respond: vi.fn(async () => {}),
  };
  let turns: Json[] = [];
  const runner = {
    setPermissionMode: vi.fn(async () => {}),
    startSettings: vi.fn((): typeof START | null => START),
    usageWindows: () => [{ minutes: 300, limit: null, usedPercent: 12, resetsAt: null }],
    subscription: () => 0,
    follow: vi.fn(async (): Promise<Json> => ({ status: { type: 'idle' } })),
    history: vi.fn(async (_threadId: string) => turns),
    restoreInstructions: vi.fn(async () => {}),
    configure: vi.fn(async () => {}),
    send: vi.fn(async (..._args: unknown[]) => {}),
  };
  const store = {
    sessions: { session: (id: string) => stored.get(id) ?? null, sessionByNativeId: (native: string) => [...stored.values()].find((one) => one.nativeSessionId === native) ?? null },
    conversations: {
      openMessages: () => [...messages.values()].filter((one) => one.delivery === 'open' || one.delivery === 'uncertain'),
      message: (id: string) => messages.get(id) ?? null,
      updateMessage: (id: string, patch: Partial<ConversationMessage>) => messages.set(id, { ...messages.get(id)!, ...patch }),
    },
  };
  const sink = (session: Session): ConversationSink => ({
    message: (nativeId, text, _at, clientId) => written.push(`${session.id} message ${nativeId} ${clientId ?? '-'} ${text}`),
    reply: (nativeId, text, _at, aside) => written.push(`${session.id} ${aside === true ? 'aside' : 'reply'} ${nativeId} ${text}`),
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
    harnessTitle: (_workItemId, title) => titles.push(title),
    modelSwitched: (...args) => switched.push(args),
  });
  const message = (id: string, patch: Partial<ConversationMessage> = {}): ConversationMessage => {
    const added = { id, sessionId: 's1', delivery: 'open', pastedAt: null, provisional: true, ...patch } as ConversationMessage;

    messages.set(id, added);
    return added;
  };
  const send = (session: Session, sent: ConversationMessage, text: string, guard: { check?: () => string | null; command?: boolean; blocked?: () => MessageHold | null } = {}) =>
    new Promise<DeliveryOutcome>((done) => adapter.send(session, sent, text, done, { check: guard.check ?? (() => null), reserve: async () => ({ current: () => true, release: () => {} }), ...(guard.command === undefined ? {} : { command: guard.command }), ...(guard.blocked === undefined ? {} : { blocked: guard.blocked }) }));

  /** The connection is lost, and a new one has the ID `next`. */
  const reconnect = (next: string) => {
    appServer.connection = '';
    lose();
    appServer.connection = next;
  };

  return { adapter, permissions: adapter.permissions, appServer, runner, stored, messages, written, logs, warnings, titles, message, send, ended, switched, reconnect, changed: () => changed, emit: (event: Json) => receive(event), turns: (value: Json[]) => (turns = value), advance: (ms: number) => (now += ms) };
}

const userItem = (recorded.user['params'] as Json)['item'] as Json;
const guard: ResolveGuard = { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) };
const replyItem = (recorded.reply['params'] as Json)['item'] as Json;

describe("Codex's conversation adapter", () => {
  it("serves app-server threads, takes a dictated message's text as written, and offers /compact and the enabled skills after a poll", async () => {
    const c = setup();

    c.appServer.request.mockImplementation(async (method) => (method === 'skills/list' ? { data: [{ skills: [{ name: 'review', description: 'Review the change', path: 'D:/skills/review', enabled: true }, { name: 'off', path: 'D:/skills/off', enabled: false }] }] } : {}));
    expect(c.adapter.supports(thread())).toBe(true);
    expect(c.adapter.supports(thread({ harnessRecord: null }))).toBe(false);
    await c.adapter.poll([thread()]);
    expect(c.adapter.commands(thread())).toEqual([{ name: 'compact', description: 'Compact the conversation' }, { name: 'review', description: 'Review the change' }]);
  });

  it("imports a followed thread's history once through its sink, a commentary message as an aside, forwards its name, and skips a thread that is starting, ended, releasing or has none", async () => {
    const c = setup([thread(), thread({ id: 's2', nativeSessionId: null }), thread({ id: 's3', nativeSessionId: 'thread-3', state: 'starting' }), thread({ id: 's4', nativeSessionId: 'thread-4', state: 'ended' }), thread({ id: 's5', nativeSessionId: 'thread-5', releasing: true })]);

    c.runner.follow.mockResolvedValue({ name: 'Investigate startup failure', status: { type: 'idle' } });
    c.turns([{ startedAt: 1, items: [userItem, { ...replyItem, id: 'native-progress', text: 'Running the sleep.', phase: 'commentary' }, replyItem] }]);
    await c.adapter.poll([...c.stored.values()]);
    await c.adapter.poll([...c.stored.values()]);

    expect(c.runner.follow).toHaveBeenCalledTimes(1);
    expect(c.written).toEqual(['s1 message native-message client-1 Run Start-Sleep -Seconds 12 in the shell, then reply OSPREY. Do not read any files.', 's1 aside native-progress Running the sleep.', 's1 reply native-reply OSPREY HERON']);
    expect(c.titles).toEqual(['Investigate startup failure']);
    expect(c.runner.restoreInstructions).toHaveBeenCalledTimes(1);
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
    c.emit({ method: 'mcpServer/elicitation/request', id: 5, params: { threadId: 'thread-1', reason: 'Choose in terminal' } });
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
    await expect(c.permissions.answer(thread(), command.id, { decision: 'd3', reason: 'No.' }, 'Phone', guard)).rejects.toThrow('Deny and stop takes no reason.');

    const named = card('item/fileChange/requestApproval', [{ acceptForSession: { scope: 'a' } }, 'toString', 'cancel'], 7);

    expect(named.decisions.map((one) => one.id)).toEqual(['d2']);
    expect(card('item/fileChange/requestApproval', {}, 8)).toMatchObject({ decisions: [], notNow: 'Volant Code cannot answer this approval; answer it in the Console.' });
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
      ['c1:2', { how: 'gone', why: "Volant Code's connection to Codex was lost." }],
    ]);

    // Codex still waits on the file change, which this server can no longer see.
    const unseen = `unseen:launch-1:${String(waiting.stateAt)}`;

    expect(c.permissions.open(waiting)).toEqual([expect.objectContaining({ id: unseen, decisions: [], notNow: 'Codex waits on an approval Volant Code cannot see since its app-server restarted. Answer it in the Console.' })]);
    expect(c.permissions.blocker(waiting)).toEqual({ requestId: unseen });
    await expect(c.permissions.answer(waiting, unseen, { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('This prompt has changed; answer the card again.');

    // The new connection's request 2 is another request.
    c.emit(approvals.fileChange);
    expect(c.permissions.open(waiting).map((one) => one.id)).toEqual(['c2:2']);
    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 2 } });
    expect(c.permissions.open(thread({ state: 'running' }))).toEqual([]);

    // The cancelled turn's end may have come while no connection heard it: a read of the thread settles it.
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

    // A thread not materialized reads as no turns: the cancelled turn's end is unknown, so the hold stays.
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
    await expect(c.permissions.answer(thread({ launchId: 'launch-2' }), 'c1:0', { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('This prompt has changed; answer the card again.');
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
    c.appServer.respond.mockRejectedValueOnce(new AppServerError('Codex disconnected; reopen the pending request.', false, true));
    await expect(c.permissions.answer(thread(), 'c1:0', { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('Codex disconnected');
    expect(c.permissions.open(thread())[0]).toMatchObject({ notNow: null, decisions: expect.arrayContaining([expect.objectContaining({ id: 'd0' })]) });

    c.appServer.respond.mockRejectedValueOnce(new Error('socket hung up'));
    await expect(c.permissions.answer(thread(), 'c1:0', { decision: 'd0' }, 'Phone', guard)).rejects.toThrow('socket hung up');
    expect(c.permissions.open(thread())[0]).toMatchObject({ decisions: [], notNow: 'Volant Code does not know whether Codex got the answer; answer it in the Console.' });
    await expect(c.permissions.answer(thread(), 'c1:0', { decision: 'd0' }, 'Phone', { ...guard })).rejects.toThrow('Volant Code does not know whether Codex got the answer');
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

  it("measures the thread's context from its token usage, answers its details, and notes a settings change made outside Volant Code and its return", async () => {
    const c = setup();

    // A live item counts once the thread is followed.
    await c.adapter.catchUp(thread());
    const settings = (model: string) => ({ method: 'thread/settings/updated', params: { threadId: 'thread-1', threadSettings: { model, effort: 'high', approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'dangerFullAccess' } } } });

    expect(c.adapter.context(thread())).toBeNull();
    c.emit({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread-1', tokenUsage: { modelContextWindow: 258_400, last: { totalTokens: 62_000, inputTokens: 60_000, cachedInputTokens: 50_000, outputTokens: 2_000, reasoningOutputTokens: 500 } } } });
    c.emit(settings('gpt-b'));
    c.emit(settings('gpt-a'));

    expect(c.adapter.context(thread())).toEqual({ used: 62_000, window: 258_400, model: null });
    expect(c.adapter.details(thread())).toEqual({ harness: 'codex', parts: { cacheRead: 50_000, cacheWrite: null, input: 10_000, output: 2_000, reasoning: 500 }, windows: [{ minutes: 300, limit: null, usedPercent: 12, resetsAt: null }] });
    expect(c.written).toEqual([
      's1 note The session\'s Codex settings changed outside Volant Code: model gpt-b (started with gpt-a). Every later turn uses them, messages sent from here included.',
      's1 note The session\'s Codex settings are back to those Volant Code started it with.',
    ]);
    // A compaction clears the request before it.
    c.emit({ method: 'item/completed', params: { threadId: 'thread-1', turnId: 't2', item: { id: 'cc1', type: 'contextCompaction' } } });
    expect(c.adapter.details(thread()).parts).toBeNull();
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
    expect(await c.send(thread(), c.message('m4'), '/nope', { command: true })).toEqual({ delivery: 'not-sent', error: 'Codex does not offer /nope here.' });
    expect(await c.send(thread(), c.message('m5'), 'hi', { check: () => 'Session ended.' })).toEqual({ delivery: 'not-sent', error: 'Session ended.' });
    c.stored.set('s1', thread({ releasing: true }));
    expect(await c.send(thread(), c.message('m6'), 'hi')).toEqual({ delivery: 'not-sent', error: 'This session is being released. Open it again before sending.' });
    expect(c.runner.send).toHaveBeenCalledTimes(2);
  });

  it("keeps a switch for the session's next message, sends it with that message's turn/start, and hears it taken once", async () => {
    const c = setup();
    const models = c.adapter.models;
    const to = { model: { requested: { follow: 'gpt-sol' }, id: 'gpt-6.2-sol' }, effort: 'xhigh' };

    expect(models.switches(thread())).toEqual({ model: true, effort: true, speed: true });
    expect(await models.switch(thread(), to, guard)).toBe('pending');
    // A later pick merges over it: Standard is sent as no tier (M193).
    expect(await models.switch(thread(), { speed: 'standard' }, guard)).toBe('pending');
    expect(models.pending!(thread())).toEqual({ ...to, speed: 'standard' });
    // Under another launch it is not this session's switch.
    expect(models.pending!(thread({ launchId: 'launch-2' }))).toBeNull();

    c.runner.send.mockRejectedValueOnce(new AppServerError('Codex refused it.', true));
    expect(await c.send(thread(), c.message('m1'), 'hello')).toEqual({ delivery: 'not-sent', error: 'Codex refused it.' });
    expect(models.pending!(thread())).not.toBeNull();
    expect(c.switched).toEqual([]);

    expect(await c.send(thread(), c.message('m2'), 'hello')).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm2', 'hello', [], undefined, expect.any(Function), { model: 'gpt-6.2-sol', effort: 'xhigh', serviceTier: null });
    expect(c.switched).toEqual([['s1', 'launch-1', { ...to, speed: 'standard' }, null]]);
    expect(models.pending!(thread())).toBeNull();
    expect(await c.send(thread(), c.message('m3'), 'again')).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm3', 'again', [], undefined, expect.any(Function));
  });

  it('keeps a switch asked on an ended session for the first message after its resume, recorded under the new launch', async () => {
    const c = setup();
    const models = c.adapter.models;

    expect(await models.switch(thread({ state: 'ended' }), { effort: 'low' }, guard)).toBe('pending');
    expect(models.pending!(thread({ state: 'ended' }))).toEqual({ effort: 'low' });
    c.stored.set('s1', thread({ launchId: 'launch-2' }));
    expect(models.pending!(thread({ launchId: 'launch-2' }))).toEqual({ effort: 'low' });
    expect(await c.send(thread({ launchId: 'launch-2' }), c.message('m1'), 'hello')).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm1', 'hello', [], undefined, expect.any(Function), { effort: 'low' });
    expect(c.switched).toEqual([['s1', 'launch-2', { effort: 'low' }, null]]);
    expect(models.pending!(thread({ launchId: 'launch-2' }))).toBeNull();

    // One asked while the session ran, then shown on its ended chip, waits for the message after the resume too.
    await models.switch(thread({ launchId: 'launch-2' }), { effort: 'high' }, guard);
    expect(models.pending!(thread({ launchId: 'launch-2', state: 'ended' }))).toEqual({ effort: 'high' });
    expect(models.pending!(thread({ launchId: 'launch-3' }))).toEqual({ effort: 'high' });
  });

  it("drops a kept switch on Undo, refuses a null effort Codex cannot send, and reports what the thread's settings say it runs", async () => {
    const c = setup();
    const models = c.adapter.models;

    await models.switch(thread(), { effort: 'low' }, guard);
    expect(models.undo!(thread())).toBe(true);
    expect(models.undo!(thread())).toBe(false);

    // Taken by a message on its way, it cannot be undone until that settles.
    let answer!: () => void;

    c.runner.send.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
    await models.switch(thread(), { effort: 'high' }, guard);

    const sent = c.send(thread(), c.message('m1'), 'hello');

    await vi.waitFor(() => expect(c.runner.send).toHaveBeenCalled());
    expect(() => models.undo!(thread())).toThrow('The switch is on its way with your message; switch again to change it.');
    answer();
    expect(await sent).toEqual({ delivery: 'sent' });
    expect(models.pending!(thread())).toBeNull();
    await expect(models.switch(thread(), { effort: null }, guard)).rejects.toThrow('Codex cannot clear the effort here; pick an effort.');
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
    expect(await c.send(thread(), c.message('m3'), 'hello')).toEqual({ delivery: 'uncertain', error: 'Codex did not confirm delivery. Volant Code will check its history; check the terminal before resending.' });

    // A message a stopped server left before writing it was never sent; one it may have written is settled the same way.
    const restarted = await new Promise<DeliveryOutcome>((done) => c.adapter.resolve(c.message('m4'), 'x', done, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) }));
    const left = await new Promise<DeliveryOutcome>((done) => c.adapter.resolve(c.message('m5', { pastedAt: 900 }), 'x', done, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) }));

    expect(restarted).toEqual({ delivery: 'not-sent', error: 'The server restarted before sending the message.' });
    expect(left.delivery).toBe('uncertain');
  });
});

describe("a Codex thread's context", () => {
  it('measures the latest request against the window Codex reports, and an unknown or empty window as none', () => {
    expect(codexContext(62_000, 258_400)).toEqual({ used: 62_000, window: 258_400, model: null });
    expect(codexContext(62_000, 0).window).toBeNull();
    expect(codexContext(62_000, null, 'gpt-b')).toEqual({ used: 62_000, window: null, model: 'gpt-b' });
  });

  it('takes the cached input out of the input and keeps the reasoning as part of the output, reading a missing or negative count as 0', () => {
    expect(codexParts({ inputTokens: 60_000, cachedInputTokens: 50_000, outputTokens: 2_000, reasoningOutputTokens: 500 })).toEqual({ cacheRead: 50_000, cacheWrite: null, input: 10_000, output: 2_000, reasoning: 500 });
    expect(codexParts({ inputTokens: -1, outputTokens: 'x' })).toEqual({ cacheRead: 0, cacheWrite: null, input: 0, output: 0, reasoning: 0 });
  });
  it('interrupts the running turn and answers once Codex reports it completed; with no running turn it says so', async () => {
    const c = setup([thread({ state: 'running' })]);
    const session = c.stored.get('s1')!;
    const guard = { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) };

    c.turns([{ id: 't1', status: 'completed' }]);
    expect(await c.adapter.interrupt(session, guard)).toBe('No turn runs.');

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
