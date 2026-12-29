import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { AppServer, AppServerError, daemonEnvironment, lines, object, pingSocket, PONG_TIMEOUT_MS, writeSocket } from '../appServer.js';
import type WebSocket from 'ws';
import type { Json } from '../appServer.js';
import { AppServerRunner, permissionOptions, SYSTEM_ERROR, threadState } from '../appServerRunner.js';
import type { Session } from '@volant/domain/model';
import type { StartAction } from '@volant/domain/contract/harness';
import { PERMISSION_PROMPT } from '../../view.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { threadOf, threadRecord } from '../../sessions/record.js';

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function peer(handler: (method: string, params: Json) => unknown = () => ({}), launch = () => ({ file: 'unused', args: [] as string[], program: 'unused' }), log: (line: string) => void = () => {}) {
  let emit = (_message: Json): void => {};
  let disconnect = (_error: string): void => {};
  const sent: Json[] = [];
  const close = vi.fn();
  const ping = vi.fn(async (): Promise<boolean> => true);
  const connect = vi.fn(async (receive: (message: Json) => void, closed: (error: string) => void, _launch: unknown) => {
    emit = receive; disconnect = closed;
    return { close, ping: () => ping(), send(message: Json) {
      sent.push(message);
      if (message['id'] === undefined || message['method'] === undefined) return;
      const method = String(message['method']);
      let result: unknown;
      try { result = method === 'initialize' ? {} : handler(method, object(message['params'])); }
      catch (error) { queueMicrotask(() => receive({ id: message['id'], error: error instanceof Error || typeof error !== 'object' ? { message: String(error) } : error })); return; }
      if (result !== undefined) void Promise.resolve(result).then(value => receive({ id: message['id'], result: value }), (error: unknown) => receive({ id: message['id'], error: { message: String(error) } }));
    } };
  });
  const appServer = new AppServer({ launch, codexHome: '/test', env: {}, log, connect, timeoutMs: 40 });
  cleanup.push(() => appServer.close());
  return { appServer, connect, close, ping, sent, emit: (message: Json) => emit(message), disconnect: () => disconnect('connection lost') };
}

describe('Codex app-server connection', () => {
  it('makes each connection with the launch detection gives then, and keeps a connection when the launch changes', async () => {
    let file = 'C:/old/codex.exe';
    const p = peer(() => ({}), () => ({ file, args: [], program: file }));
    await p.appServer.request('one');
    file = 'C:/new/codex.exe';
    await p.appServer.request('two');
    // The open connection stays, so its approvals and threads stay; Codex's daemon start would not replace the running daemon anyway.
    expect(p.connect).toHaveBeenCalledTimes(1);
    expect(p.connect.mock.calls[0]![2]).toEqual({ file: 'C:/old/codex.exe', args: [], program: 'C:/old/codex.exe' });

    p.disconnect();
    await p.appServer.request('three');
    expect(p.connect).toHaveBeenCalledTimes(2);
    expect(p.connect.mock.calls[1]![2]).toEqual({ file: 'C:/new/codex.exe', args: [], program: 'C:/new/codex.exe' });
  });
  it('logs a method it neither reads nor ignores once, without its params', async () => {
    const logs: string[] = [];
    const p = peer(undefined, undefined, (line) => logs.push(line));
    await p.appServer.request('one');
    p.emit({ method: 'thread/brandNew', params: { text: 'secret' } });
    p.emit({ method: 'thread/brandNew', params: { text: 'secret' } });
    p.emit({ method: 'turn/started', params: {} });
    p.emit({ method: 'warning', params: {} });
    expect(logs).toEqual([expect.stringMatching(/^codex .* sent thread\/brandNew, which Volant Code neither reads nor ignores$/)]);
  });
  it('accepts a null write callback and distinguishes a closed socket from an unknown write failure', async () => {
    const send = vi.fn((_text: unknown, callback: (error: Error | null) => void) => callback(null));
    await expect(writeSocket({readyState:1,send} as unknown as Pick<WebSocket,'readyState'|'send'>,{id:1})).resolves.toBeUndefined();
    await expect(writeSocket({readyState:3,send} as unknown as Pick<WebSocket,'readyState'|'send'>,{id:2})).rejects.toMatchObject({refused:false,notSent:true});
    expect(send).toHaveBeenCalledTimes(1);
    send.mockImplementationOnce((_text,callback)=>callback(new Error('write failed')));
    await expect(writeSocket({readyState:1,send} as unknown as Pick<WebSocket,'readyState'|'send'>,{id:3})).rejects.toThrow('write failed');
  });
  it('initializes once before concurrent calls, delivers events and responds to server requests', async () => {
    const p = peer(() => ({ value: 1 }));
    const event = vi.fn(); const unlisten = p.appServer.listen(event);
    expect(await Promise.all([p.appServer.request('one'), p.appServer.request('two')])).toEqual([{ value: 1 }, { value: 1 }]);
    expect(p.connect).toHaveBeenCalledTimes(1);
    expect(p.sent.map(m => m['method'])).toEqual(['initialize', 'initialized', 'one', 'two']);
    p.emit({ method: 'thread/started', params: { thread: { id: 'thread-1' } } });
    expect(event).toHaveBeenCalledWith({ method: 'thread/started', params: { thread: { id: 'thread-1' } } });
    await p.appServer.respond(0, { decision: 'decline' });
    expect(p.sent.at(-1)).toEqual({ id: 0, result: { decision: 'decline' } });
    unlisten(); p.emit({ method: 'ignored' }); expect(event).toHaveBeenCalledTimes(1);
  });

  it('distinguishes a refusal from lost delivery, rejects pending calls and reconnects without replaying them', async () => {
    const p = peer(method => { if (method === 'refuse') throw new Error('denied'); return undefined; });
    await expect(p.appServer.request('refuse')).rejects.toMatchObject({ refused: true, message: 'Error: denied' });
    const waiting = p.appServer.request('send');
    const rejected = expect(waiting).rejects.toMatchObject({ refused: false, message: 'connection lost' });
    await vi.waitFor(() => expect(p.sent.at(-1)?.['method']).toBe('send'), { interval: 1 });
    p.disconnect();
    await rejected;
    await expect(p.appServer.respond(1, {})).rejects.toThrow('disconnected');
    await expect(p.appServer.request('timeout')).rejects.toThrow('outcome is unknown');
    expect(p.connect).toHaveBeenCalledTimes(2);
    expect(p.sent.filter(m => m['method'] === 'send')).toHaveLength(1);
    p.appServer.close(); await expect(p.appServer.request('closed')).rejects.toThrow('has closed');
  });

  it('gives each connection a random ID, empty while none is open or after a failed attempt, and tells of each loss', async () => {
    const failing = peer();

    failing.connect.mockRejectedValueOnce(new Error('refused'));
    await expect(failing.appServer.request('first')).rejects.toThrow('refused');
    expect(failing.appServer.connection).toBe('');

    const p = peer();
    const lost = vi.fn();

    p.appServer.listenLost(lost);
    expect(p.appServer.connection).toBe('');
    await p.appServer.request('first');
    const first = p.appServer.connection;

    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    p.disconnect();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(p.appServer.connection).toBe('');
    // An answer with no connection was not sent.
    await expect(p.appServer.respond(1, {})).rejects.toMatchObject({ notSent: true });
    await p.appServer.request('second');
    expect(p.appServer.connection).not.toBe(first);
  });

  it('checks a request at dispatch, after the wait for the connection, and refuses it unsent when the check fails then', async () => {
    const p = peer(() => ({ ok: true }));
    let connected = (): void => {};
    const real = p.connect.getMockImplementation()!;
    p.connect.mockImplementationOnce(async (receive, closed, launch) => { await new Promise<void>(resolve => { connected = resolve; }); return real(receive, closed, launch); });
    let reason: string | null = null;
    const waiting = p.appServer.request('turn/start', { threadId: 'thread-1' }, () => reason);
    await vi.waitFor(() => expect(p.connect).toHaveBeenCalledTimes(1), { interval: 1 });
    reason = 'The session ended.';
    connected();
    await expect(waiting).rejects.toMatchObject({ message: 'The session ended.', refused: false, notSent: true });
    expect(p.sent.some(m => m['method'] === 'turn/start')).toBe(false);
    reason = null;
    expect(await p.appServer.request('turn/start', { threadId: 'thread-1' }, () => reason)).toEqual({ ok: true });
    expect(p.sent.filter(m => m['method'] === 'turn/start')).toHaveLength(1);
  });

  describe('a connection quiet for over a second (M203)', () => {
    let now = 10_000;
    const lostPing = (p: ReturnType<typeof peer>) => async (): Promise<boolean> => { p.disconnect(); throw new AppServerError('The connection to Codex closed.', false, true); };
    afterEach(() => vi.restoreAllMocks());
    function quiet(handler?: (method: string, params: Json) => unknown) {
      now = 10_000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      const logs: string[] = [];
      const p = peer(handler, undefined, (line) => logs.push(line));
      const lost = vi.fn();
      p.appServer.listenLost(lost);
      return { ...p, logs, lost };
    }

    it('is checked before a request, and one recently heard from is not', async () => {
      const p = quiet();
      await p.appServer.request('one');
      now += 1_000;
      await p.appServer.request('two');
      expect(p.ping).not.toHaveBeenCalled();
      now += 1_001;
      await p.appServer.ready();
      // The pong counts as hearing from it; so does a check that went unanswered, so a busy daemon delays one request only.
      await p.appServer.ready();
      expect(p.ping).toHaveBeenCalledTimes(1);
      now += 1_001;
      p.ping.mockResolvedValueOnce(false);
      await p.appServer.ready();
      await p.appServer.ready();
      expect(p.ping).toHaveBeenCalledTimes(2);
      expect(p.connect).toHaveBeenCalledTimes(1);
    });

    it('is replaced when the check finds it closed, and the request goes once, on the new connection', async () => {
      const p = quiet(() => ({ ok: true }));
      await p.appServer.request('one');
      const first = p.appServer.connection;
      now += 5_000;
      p.ping.mockImplementationOnce(lostPing(p));
      expect(await p.appServer.request('thread/start')).toEqual({ ok: true });
      expect(p.connect).toHaveBeenCalledTimes(2);
      expect(p.lost).toHaveBeenCalledTimes(1);
      expect(p.appServer.connection).not.toBe(first);
      expect(p.sent.map(m => m['method']).filter(m => m !== undefined)).toEqual(['initialize', 'initialized', 'one', 'initialize', 'initialized', 'thread/start']);
      expect(p.logs).toEqual(['Codex connection was lost while idle, as after a daemon restart or update; reconnecting.']);
    });

    it('is retired by a check that hears of the close first, once for concurrent requests', async () => {
      const p = quiet(() => ({ ok: true }));
      await p.appServer.request('one');
      now += 5_000;
      p.ping.mockImplementationOnce(async () => { throw new AppServerError('The connection to Codex closed.', false, true); });
      await Promise.all([p.appServer.request('two'), p.appServer.request('three')]);
      expect(p.ping).toHaveBeenCalledTimes(1);
      expect(p.connect).toHaveBeenCalledTimes(2);
      expect(p.lost).toHaveBeenCalledTimes(1);
      expect(p.sent.filter(m => m['method'] === 'two' || m['method'] === 'three')).toHaveLength(2);
      // The retired connection's own close, arriving late, retires nothing.
      p.connect.mock.calls[0]![1]('The connection to Codex closed.');
      expect(p.lost).toHaveBeenCalledTimes(1);
      await p.appServer.request('four');
      expect(p.connect).toHaveBeenCalledTimes(2);
    });

    it('is kept when the daemon does not answer the check in time', async () => {
      const p = quiet(() => ({ ok: true }));
      await p.appServer.request('one');
      now += 5_000;
      p.ping.mockResolvedValueOnce(false);
      await p.appServer.request('two');
      expect(p.connect).toHaveBeenCalledTimes(1);
      expect(p.lost).not.toHaveBeenCalled();
    });

    it('refuses the request when the client closes during the check', async () => {
      const p = quiet();
      await p.appServer.request('one');
      now += 5_000;
      p.ping.mockImplementationOnce(async () => { p.appServer.close(); return true; });
      await expect(p.appServer.request('two')).rejects.toThrow('has closed');
      expect(p.sent.some(m => m['method'] === 'two')).toBe(false);
      expect(p.logs).toEqual([]);
    });

    it('never sends again a request written after a good check whose connection is then lost', async () => {
      const p = quiet((method) => method === 'thread/start' ? undefined : { ok: true });
      await p.appServer.request('one');
      now += 5_000;
      const start = p.appServer.request('thread/start');
      const rejected = expect(start).rejects.toMatchObject({ refused: false, notSent: false, message: 'connection lost' });
      await vi.waitFor(() => expect(p.sent.at(-1)?.['method']).toBe('thread/start'), { interval: 1 });
      expect(p.ping).toHaveBeenCalledTimes(1);
      p.disconnect();
      await rejected;
      await p.appServer.request('two');
      expect(p.sent.filter(m => m['method'] === 'thread/start')).toHaveLength(1);
    });
  });

  describe('pingSocket', () => {
    afterEach(() => vi.useRealTimers());
    function socket(readyState = 1) {
      const emitter = new EventEmitter();
      return Object.assign(emitter, { readyState, ping: vi.fn() }) as unknown as EventEmitter & Pick<WebSocket, 'readyState' | 'ping' | 'once' | 'off'> & { ping: ReturnType<typeof vi.fn> };
    }
    const listeners = (s: EventEmitter): number => ['pong', 'close', 'error'].reduce((n, e) => n + s.listenerCount(e), 0);

    it('answers true on the pong, false after the timeout, and rejects on a close or a socket that is not open, leaving no listener', async () => {
      vi.useFakeTimers();
      const s = socket();
      const answered = pingSocket(s);
      expect(s.ping).toHaveBeenCalledTimes(1);
      s.emit('pong');
      await expect(answered).resolves.toBe(true);
      expect(listeners(s)).toBe(0);

      const silent = pingSocket(s);
      vi.advanceTimersByTime(PONG_TIMEOUT_MS - 1);
      s.emit('unrelated');
      vi.advanceTimersByTime(1);
      await expect(silent).resolves.toBe(false);
      expect(listeners(s)).toBe(0);
      // A late pong or close affects nothing.
      s.emit('pong'); s.emit('close');

      const closing = pingSocket(s);
      s.emit('close');
      await expect(closing).rejects.toMatchObject({ message: 'The connection to Codex closed.', notSent: true });
      expect(listeners(s)).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      await expect(pingSocket(socket(3))).rejects.toMatchObject({ notSent: true });
      const failing = socket();
      failing.ping.mockImplementation(() => { throw new Error('write after end'); });
      await expect(pingSocket(failing)).rejects.toMatchObject({ notSent: true });
      expect(listeners(failing)).toBe(0);
    });
  });

  it('ignores responses from a retired connection and unknown IDs', async () => {
    const p = peer(); await p.appServer.request('one');
    p.emit({ id: 999, result: {} }); p.emit({ id: 'foreign', result: {} });
    p.disconnect(); await p.appServer.request('two');
    expect(p.connect).toHaveBeenCalledTimes(2);
    expect(object(null)).toEqual({}); expect(object([])).toEqual({}); expect(object({ a: 1 })).toEqual({ a: 1 });
  });
});

describe('Codex app-server runner', () => {
  function setup(handler?: (method: string, params: Json) => unknown, currentInstructions?: () => string) {
    const dir = mkdtempSync(join(tmpdir(), 'vc-appserver-')); cleanup.push(() => rmSync(dir, { force: true, recursive: true }));
    const session = { id: 's1', harness: 'codex', nativeSessionId: null, state: 'starting', harnessRecord: threadRecord(null), released: false, cwd: dir, workItemId: 1 } as Session;
    const state = vi.fn();
    const limitFound = vi.fn();
    const log = vi.fn();
    const p = peer(handler ?? ((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } } : method === 'thread/turns/list' ? { data: [] } : { thread: { id: 'thread-1', status: { type: 'idle' } } }));
    const runner = new AppServerRunner({ appServer: p.appServer, session: () => session, sessions: () => [session], created: (_id, native) => { session.nativeSessionId = native; }, instructions: () => 'contract and rules', ...(currentInstructions === undefined ? {} : { currentInstructions }), artifactsDir: (cwd, workItemId) => join(cwd, '.wip', 'artifacts', `w${workItemId}`), saveRecord: (_id, record) => { session.harnessRecord = record; }, state, limitFound, now: () => 1, log });
    const action = { sessionId: 's1', cwd: dir, workItemId: 1, permissionMode: 'acceptEdits', model: null, prompt: 'hello', name: 'task', contract: 'contract' } as StartAction;
    return { ...p, runner, session, state, limitFound, action, log };
  }

  it('starts a persistent thread with its contract, model and per-thread permissions, then sends the first prompt once', async () => {
    const p = setup();
    expect(await p.runner.start({ ...p.action, model: 'test-model', prompt: '/skill 12' })).toEqual({ nativeSessionId: 'thread-1', shortId: 'thread-1' });
    expect(p.session.nativeSessionId).toBe('thread-1');
    expect(p.sent.find(m => m['method'] === 'thread/start')?.['params']).toMatchObject({ cwd: p.action.cwd, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write', model: 'test-model', developerInstructions: 'contract and rules' });
    expect(p.sent.find(m => m['method'] === 'turn/start')?.['params']).toEqual({ threadId: 'thread-1', clientUserMessageId: 'vc-start-s1', input: [{ type: 'text', text: '$skill 12' }] });
   
  });

  it('rejoins a thread subscribed on a lost connection before sending to it, and sends nothing when the rejoin fails', async () => {
    const p = setup();
    await p.runner.start({ ...p.action, prompt: '' });
    p.disconnect();
    await p.runner.send('thread-1', 'm1', 'hi');
    const methods = (): unknown[] => p.sent.map(m => m['method']).filter(m => m !== undefined && m !== 'initialize' && m !== 'initialized');
    expect(methods()).toEqual(['thread/start', 'thread/name/set', 'thread/resume', 'turn/start']);

    // Joined on this connection: sent at once.
    await p.runner.send('thread-1', 'm2', 'hi');
    expect(methods().slice(4)).toEqual(['turn/start']);

    const q = setup((method) => { if (method === 'thread/resume') throw new Error('no such thread'); return method === 'thread/start' ? { thread: { id: 'thread-1' } } : {}; });
    await q.runner.start({ ...q.action, prompt: '' });
    q.disconnect();
    await expect(q.runner.send('thread-1', 'm1', 'hi')).rejects.toMatchObject({ refused: true });
    expect(q.sent.some(m => m['method'] === 'turn/start')).toBe(false);
  });

  it('rejoins a thread whose rejoin did not finish before the next message', async () => {
    let refuse = true;
    const p = setup((method) => {
      if (method === 'thread/inject_items' && refuse) { refuse = false; throw new Error('busy'); }
      return method === 'thread/start' ? { thread: { id: 'thread-1' } } : { thread: { id: 'thread-1', status: { type: 'idle' } } };
    }, () => 'changed rules');
    await p.runner.start({ ...p.action, prompt: '' });
    p.disconnect();
    await expect(p.runner.send('thread-1', 'm1', 'hi')).rejects.toMatchObject({ refused: true });
    await p.runner.send('thread-1', 'm2', 'hi');
    const methods = p.sent.map(m => m['method']).filter(m => m === 'thread/resume' || m === 'thread/inject_items' || m === 'turn/start');
    expect(methods).toEqual(['thread/resume', 'thread/inject_items', 'thread/resume', 'thread/inject_items', 'turn/start']);
  });

  it('refuses a message unsent, without a local path, when Codex cannot be reached again before it is sent', async () => {
    const p = setup();
    await p.runner.start({ ...p.action, prompt: '' });
    p.disconnect();
    p.connect.mockRejectedValueOnce(Object.assign(new Error('spawn /private/bin/codex ENOENT'), { code: 'ENOENT', syscall: 'spawn /private/bin/codex' }));
    const error = await p.runner.send('thread-1', 'm1', 'hi').catch((e: unknown) => e);
    expect(error).toMatchObject({ notSent: true, message: 'The message was not sent: Codex could not be reached or could not rejoin the thread (ENOENT). Send the message again.' });
    expect(p.sent.some(m => m['method'] === 'turn/start')).toBe(false);
  });

  it('refuses a message unsent when a later check replaces the connection it was prepared for (M203)', async () => {
    // Over a second passes between any two readings, so each request is checked first.
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 1_500));
    cleanup.push(() => vi.restoreAllMocks());
    const p = setup();
    await p.runner.start({ ...p.action, prompt: '' });
    // The send's own check passes; the request's check then finds the connection lost.
    p.ping.mockResolvedValueOnce(true);
    p.ping.mockImplementationOnce(async () => { p.disconnect(); throw new AppServerError('The connection to Codex closed.', false, true); });
    await expect(p.runner.send('thread-1', 'm1', 'hi')).rejects.toMatchObject({ notSent: true, message: 'The connection to Codex was replaced before the request was sent. Try again.' });
    expect(p.sent.some(m => m['method'] === 'turn/start')).toBe(false);
    // The next message rejoins the thread on the new connection.
    await p.runner.send('thread-1', 'm2', 'hi');
    expect(p.sent.map(m => m['method']).filter(m => m === 'thread/resume' || m === 'turn/start')).toEqual(['thread/resume', 'turn/start']);
  });

  describe('with each request checked first (M203)', () => {
    // Over a second passes between any two readings of the clock.
    function checked(handler?: (method: string, params: Json) => unknown, currentInstructions?: () => string) {
      let now = 10_000;
      vi.spyOn(performance, 'now').mockImplementation(() => (now += 1_500));
      cleanup.push(() => vi.restoreAllMocks());
      return setup(handler, currentInstructions);
    }
    const lose = (p: ReturnType<typeof setup>) => async (): Promise<boolean> => { p.disconnect(); throw new AppServerError('The connection to Codex closed.', false, true); };
    const methods = (p: ReturnType<typeof setup>): unknown[] => p.sent.map(m => m['method']).filter(m => m === 'thread/resume' || m === 'thread/inject_items' || m === 'turn/start');

    it('sends nothing more of a rejoin whose connection is replaced after the resume, and rejoins at the next message', async () => {
      const p = checked(undefined, () => 'changed rules');
      await p.runner.start({ ...p.action, prompt: '' });
      p.disconnect();
      p.ping.mockImplementation(async () => p.sent.at(-1)?.['method'] === 'thread/resume' && methods(p).length === 1 ? lose(p)() : true);
      await expect(p.runner.send('thread-1', 'm1', 'hi')).rejects.toMatchObject({ notSent: true });
      expect(methods(p)).toEqual(['thread/resume']);
      await p.runner.send('thread-1', 'm2', 'hi');
      expect(methods(p)).toEqual(['thread/resume', 'thread/resume', 'thread/inject_items', 'turn/start']);
    });

    it('rejoins at the next message a thread left unjoined by resumeThread whose rejoin failed', async () => {
      let refuse = false;
      let rules = 'changed rules';
      const p = checked((method) => {
        if (method === 'thread/inject_items' && refuse) { refuse = false; throw new Error('busy'); }
        return method === 'thread/start' ? { thread: { id: 'thread-1' } } : { thread: { id: 'thread-1', status: { type: 'idle' } } };
      }, () => rules);
      await p.runner.start({ ...p.action, prompt: '' });
      await p.runner.resumeThread(p.session);
      p.disconnect();
      rules = 'rules changed again';
      refuse = true;
      await expect(p.runner.send('thread-1', 'm1', 'hi')).rejects.toMatchObject({ refused: true });
      await p.runner.send('thread-1', 'm2', 'hi');
      // resumeThread's own resume and injection come first.
      expect(methods(p).slice(2)).toEqual(['thread/resume', 'thread/inject_items', 'thread/resume', 'thread/inject_items', 'turn/start']);
    });

    it('refuses a message unsent when the check of its own request finds the connection lost and Codex cannot be reached', async () => {
      const p = checked();
      await p.runner.start({ ...p.action, prompt: '' });
      p.ping.mockResolvedValueOnce(true);
      p.ping.mockImplementationOnce(lose(p));
      p.connect.mockRejectedValueOnce(Object.assign(new Error('spawn /private/bin/codex ENOENT'), { code: 'ENOENT', syscall: 'spawn /private/bin/codex' }));
      await expect(p.runner.send('thread-1', 'm1', 'hi')).rejects.toMatchObject({ notSent: true, message: expect.stringContaining('(ENOENT)') });
      expect(p.sent.some(m => m['method'] === 'turn/start')).toBe(false);
    });
  });

  it('changes only the chosen thread permissions and restores them on explicit resume', async () => {
    const p = setup();
    await p.runner.start({ ...p.action, prompt: '' });
    await p.runner.setPermissionMode(p.session, 'auto');
    await p.runner.setPermissionMode(p.session, 'acceptEdits');
    await p.runner.resumeThread({ ...p.session, permissionMode: 'bypassPermissions' }, undefined, 'next-launch');
    await expect(p.runner.setPermissionMode(p.session, 'dontAsk')).rejects.toThrow('Codex cannot use this permission mode.');
    const changes = p.sent.filter((m) => m['method'] === 'thread/settings/update').map((m) => m['params']);
    expect(changes).toEqual([
      { threadId: 'thread-1', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandboxPolicy: { type: 'workspaceWrite', networkAccess: true, writableRoots: [join(p.session.cwd, '.wip', 'artifacts', 'w1')] } },
      { threadId: 'thread-1', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: { type: 'workspaceWrite', networkAccess: false, writableRoots: [join(p.session.cwd, '.wip', 'artifacts', 'w1')] } },
      { threadId: 'thread-1', approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'dangerFullAccess' } },
    ]);
    expect(p.sent.filter((m) => m['method'] === 'turn/start')).toHaveLength(0);
  });

  it('starts a thread with its effort in the config beside the sandbox keys, and a faster service tier, but none for standard', async () => {
    const p = setup();
    await p.runner.start({ ...p.action, effort: 'xhigh', speed: 'priority' });
    const params = p.sent.find(m => m['method'] === 'thread/start')?.['params'] as Json;
    expect(params).toMatchObject({ serviceTier: 'priority', config: { model_reasoning_effort: 'xhigh' } });
    expect(Object.keys(params['config'] as Json).length).toBeGreaterThan(1);

    const q = setup();
    await q.runner.start({ ...q.action, effort: null, speed: 'standard' });
    const plain = q.sent.find(m => m['method'] === 'thread/start')?.['params'] as Json;
    expect(plain).not.toHaveProperty('serviceTier');
    expect(plain['config']).not.toHaveProperty('model_reasoning_effort');
  });

  it('leaves a promptless thread idle and refuses retired modes', async () => {
    const p = setup();
    expect(await p.runner.start({ ...p.action, permissionMode: 'dontAsk' })).toEqual({ error: 'Codex cannot use permission mode dontAsk.' });
    expect(await p.runner.start({ ...p.action, prompt: '' })).toEqual({ nativeSessionId: 'thread-1', shortId: 'thread-1' });
    expect(p.sent.some(m => m['method'] === 'turn/start')).toBe(false);
  });

  it('observes native turn and request state, ignoring unrelated threads and hook markers', async () => {
    const p = setup(); await p.runner.start(p.action); p.session.state = 'running';
    p.emit({ method: 'turn/started', params: { threadId: 'other' } }); expect(p.state).not.toHaveBeenCalled();
    p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
    p.emit({ method: 'item/commandExecution/requestApproval', id: 0, params: { threadId: 'thread-1' } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'waiting', PERMISSION_PROMPT);
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error: { message: 'broken' } } } });
    p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'idle' } } });
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'broken' }] });
  });

  /** A runner whose `thread/read` (or `thread/turns/list` with `listed`) answers only on `answer()` while `hold` is set. */
  function held(listed?: Json[]) {
    const gate = { hold: false, answer: (): void => {} };
    const later = (value: Json) => gate.hold ? new Promise((resolve) => { gate.answer = () => resolve(value); }) : value;
    const p = setup((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } }
      : method === 'thread/turns/list' ? (listed === undefined ? { data: [] } : later({ data: listed }))
      : listed === undefined ? later({ thread: { id: 'thread-1', status: { type: 'idle' } } }) : { thread: { id: 'thread-1', status: { type: 'idle' } } });
    return { ...p, gate };
  }

  it('reports the state a notification gave while its read ran, over the older read, and the read once none came', async () => {
    const p = held();
    await p.runner.start({ ...p.action, prompt: '' }); p.session.state = 'idle';
    p.gate.hold = true;
    const read = p.runner.observe([p.session]);
    await vi.waitFor(() => expect(p.sent.some(m => m['method'] === 'thread/read')).toBe(true), { interval: 1 });
    p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
    p.gate.answer();
    expect(await read).toEqual({ sessions: [{ sessionId: 's1', state: 'running', detail: null }] });
    p.gate.hold = false;
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'idle', detail: null }] });
  });

  it('takes a read another caller began before a notification as older than it', async () => {
    const p = held();
    await p.runner.start({ ...p.action, prompt: '' }); p.session.state = 'idle';
    p.gate.hold = true;
    const conversation = p.runner.follow(p.session);
    await vi.waitFor(() => expect(p.sent.some(m => m['method'] === 'thread/read')).toBe(true), { interval: 1 });
    p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
    const read = p.runner.observe([p.session]);
    p.gate.answer();
    await conversation;
    expect(await read).toEqual({ sessions: [{ sessionId: 's1', state: 'running', detail: null }] });
  });

  it('reports the state a notification gave while a read ran that Codex then refused, as for an unwritten rollout', async () => {
    let refuse = (): void => {};
    const p = setup((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } }
      : method === 'thread/read' ? new Promise((_resolve, reject) => { refuse = () => reject(new Error('failed to read thread: rollout at /tmp/r.jsonl is empty')); })
      : {});
    await p.runner.start({ ...p.action, prompt: '' }); p.session.state = 'idle';
    const read = p.runner.observe([p.session]);
    await vi.waitFor(() => expect(p.sent.some(m => m['method'] === 'thread/read')).toBe(true), { interval: 1 });
    p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
    refuse();
    expect(await read).toEqual({ sessions: [{ sessionId: 's1', state: 'running', detail: null }] });
  });

  it('keeps the limit a failed turn notified while its read listed the last turn, and replays it', async () => {
    const p = held([{ id: 't1', status: 'completed' }]);
    await p.runner.start({ ...p.action, prompt: '' }); p.session.state = 'running';
    p.gate.hold = true;
    const read = p.runner.observe([p.session]);
    await vi.waitFor(() => expect(p.sent.some(m => m['method'] === 'thread/turns/list')).toBe(true), { interval: 1 });
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error: { message: 'Usage limit.', codexErrorInfo: 'usageLimitExceeded' } } } });
    p.gate.answer();
    const failed = { sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage' }) };
    expect(await read).toEqual({ sessions: [failed] });
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [failed] });
  });

  it('reads a usage or rate limit from a failed turn, with the reset of a full window from a rate-limit update', async () => {
    const p = setup(); await p.runner.start(p.action); p.session.state = 'running';
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, resetsAt: 7_200, windowDurationMins: 300 }, secondary: { usedPercent: 40, resetsAt: 900_000 } } } });
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error: { message: "You've hit your usage limit. Try again later.", codexErrorInfo: 'usageLimitExceeded' } } } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'failed', 'rate_limit', { kind: 'usage', window: null, resetsAt: 7_200_000, exact: true, cli: false, message: "You've hit your usage limit. Try again later." });

    p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 20, resetsAt: 7_200 } } } });
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error: { message: 'Slow down.', codexErrorInfo: 'rateLimitExceeded' } } } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'failed', 'rate_limit', { kind: 'throttle', window: null, resetsAt: null, exact: false, cli: false, message: 'Slow down.' });

    p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error: { message: 'Overloaded.', codexErrorInfo: 'serverOverloaded' } } } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'failed', 'Overloaded.');
  });

  it("keeps a full window's reset through a sparse update of another window or limit", async () => {
    const p = setup(); await p.runner.start(p.action); p.session.state = 'running';
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, resetsAt: 7_200 }, secondary: { usedPercent: 40, resetsAt: 900_000 } } } });
    // Each update names only the windows it changes.
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', secondary: { usedPercent: 45, resetsAt: 900_000 } } } });
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex_other', limitName: 'GPT-6 Mini', primary: { usedPercent: 3, resetsAt: null } } } });
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error: { message: 'Usage limit.', codexErrorInfo: 'usageLimitExceeded' } } } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'failed', 'rate_limit', expect.objectContaining({ kind: 'usage', resetsAt: 7_200_000, exact: true }));
  });

  it('gives a usage limit read without a reset the reset of a rate-limit update that comes after the failed turn, and replays it on a read', async () => {
    const p = setup(); await p.runner.start(p.action); p.session.state = 'running';
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error: { message: 'Usage limit.', codexErrorInfo: 'usageLimitExceeded' } } } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'failed', 'rate_limit', expect.objectContaining({ resetsAt: null }));
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 100, resetsAt: 9_000 } } } });
    expect(p.limitFound).toHaveBeenCalledWith('s1', expect.objectContaining({ kind: 'usage', resetsAt: 9_000_000, exact: true }));
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 100, resetsAt: 9_000 } } } });
    expect(p.limitFound).toHaveBeenCalledTimes(1);
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ resetsAt: 9_000_000 }) }] });
  });

  it("takes a turn refused at a usage limit from its turn/completed, not from the systemError status Codex sets just before it", async () => {
    let status = 'idle';
    const p = setup((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } } : method === 'thread/turns/list' ? { data: [] } : { thread: { id: 'thread-1', status: { type: status } } });
    await p.runner.start(p.action); p.session.state = 'running';
    const usage = { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' };
    // Codex 0.178.0's order for a refused turn (docs/research/codex.md M204).
    p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'active', activeFlags: [] } } });
    p.emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 't1', status: 'inProgress' } } });
    p.emit({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, resetsAt: 7_200, windowDurationMins: 300 } } } });
    p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'systemError' } } });
    p.emit({ method: 'error', params: { threadId: 'thread-1', turnId: 't1', willRetry: false, error: usage } });
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 't1', status: 'failed', error: usage } } });
    expect(p.state.mock.calls.filter(([, , detail]) => detail === SYSTEM_ERROR)).toEqual([]);
    expect(p.state).toHaveBeenLastCalledWith('s1', 'failed', 'rate_limit', expect.objectContaining({ kind: 'usage', resetsAt: 7_200_000 }));
    const calls = p.state.mock.calls.length;

    // A systemError after the turn's own failure keeps that failure and its limit, heard or read.
    p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'systemError' } } });
    expect(p.state).toHaveBeenCalledTimes(calls);
    status = 'systemError';
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ resetsAt: 7_200_000 }) }] });
  });

  it("leaves a systemError heard before any state of the thread to the roster read, which takes the last turn's limit", async () => {
    const p = setup((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } } : method === 'thread/turns/list' ? { data: [{ status: 'failed', error: { message: 'Usage limit.', codexErrorInfo: 'usageLimitExceeded' } }] } : { thread: { id: 'thread-1', status: { type: 'systemError' } } });
    await p.runner.start(p.action); p.session.state = 'running';
    p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'systemError' } } });
    expect(p.state).not.toHaveBeenCalled();
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage' }) }] });
  });

  it("reads the last turn again when only a systemError status said the thread failed", async () => {
    let tail: Json = { status: 'completed' };
    const p = setup((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } } : method === 'thread/turns/list' ? { data: [tail] } : { thread: { id: 'thread-1', status: { type: 'systemError' } } });
    await p.runner.start(p.action); p.session.state = 'running';
    expect((await p.runner.observe([p.session]))).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: SYSTEM_ERROR }] });
    tail = { status: 'failed', error: { message: 'Usage limit.', codexErrorInfo: 'usageLimitExceeded' } };
    expect((await p.runner.observe([p.session]))).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage' }) }] });
  });

  it('fails a session on a systemError outside a turn', async () => {
    const p = setup(); await p.runner.start(p.action); p.session.state = 'idle';
    p.emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 't1', status: 'inProgress' } } });
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 't1', status: 'completed' } } });
    p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'systemError' } } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'failed', SYSTEM_ERROR);
  });

  it("reads a systemError thread's last turn: its limit, its error, a turn still in progress, else the system error", async () => {
    const read = async (tail: Json, running = false) => {
      const p = setup((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } } : method === 'thread/turns/list' ? { data: [tail] } : { thread: { id: 'thread-1', status: { type: 'systemError' } } });
      await p.runner.start(p.action); p.session.state = 'running';
      // A read between the status and its turn/completed, as the roster's, lists the turn although the live state says it runs.
      if (running) p.emit({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 't1', status: 'inProgress' } } });
      const observed = await p.runner.observe([p.session]);
      return 'sessions' in observed ? observed.sessions : observed;
    };

    expect(await read({ status: 'failed', error: { message: 'Usage limit.', codexErrorInfo: 'usageLimitExceeded' } })).toEqual([{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage' }) }]);
    expect(await read({ status: 'failed', error: { message: 'Usage limit.', codexErrorInfo: 'usageLimitExceeded' } }, true)).toEqual([{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage' }) }]);
    expect(await read({ status: 'failed', error: { message: 'The model is unavailable.' } })).toEqual([{ sessionId: 's1', state: 'failed', detail: 'The model is unavailable.' }]);
    expect(await read({ status: 'inProgress' }, true)).toEqual([{ sessionId: 's1', state: 'running', detail: null }]);
    expect(await read({ status: 'completed' })).toEqual([{ sessionId: 's1', state: 'failed', detail: SYSTEM_ERROR }]);
  });

  it("takes a failed turn whose error says rate_limit with no limit Codex names as a failure, whether it is heard or listed", async () => {
    const error = { message: 'rate_limit' };
    const live = setup(); await live.runner.start(live.action); live.session.state = 'running';
    live.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { status: 'failed', error } } });
    expect(live.state).toHaveBeenLastCalledWith('s1', 'failed', 'rate_limit');
    expect(await live.runner.observe([live.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'rate_limit' }] });

    const listed = setup((method) => method === 'thread/start' ? { thread: { id: 'thread-1' } } : method === 'thread/turns/list' ? { data: [{ status: 'failed', error }] } : { thread: { id: 'thread-1', status: { type: 'idle' } } });
    await listed.runner.start(listed.action); listed.session.state = 'running';
    expect(await listed.runner.observe([listed.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'rate_limit' }] });
  });

  it('interrupts only the named thread and unsubscribes, without stopping the daemon', async () => {
    const p = setup((method) => method === 'thread/read' ? { thread: { status: { type: 'active' } } } : method === 'thread/turns/list' ? { data: [{ id: 'turn-1', status: 'inProgress' }, { id: 'old', status: 'completed' }] } : {});
    expect(await p.runner.stop({ sessionId: 's1', shortId: 'thread-1' }, 'operator')).toBeNull();
    expect(p.sent.filter(m => m['method'] === 'turn/interrupt')).toEqual([{ id: 4, method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } }]);
    expect(p.sent.at(-1)?.['method']).toBe('thread/unsubscribe');
    expect(p.sent.some(m => /daemon|shutdown/.test(String(m['method'])))).toBe(false);
    expect(await p.runner.stop({ sessionId: 's1', shortId: null }, 'operator')).toBeNull();
  });

  it('neither interrupts nor leaves the thread for a stop of a launch the session no longer runs under, checked at each write', async () => {
    const p = setup((method) => method === 'thread/read' ? { thread: { status: { type: 'active' } } } : method === 'thread/turns/list' ? { data: [{ id: 'turn-1', status: 'inProgress' }] } : {});

    p.session.launchId = 'launch-2';
    expect(await p.runner.stop({ sessionId: 's1', shortId: 'thread-1', launchId: 'launch-1' }, 'operator')).toEqual({ error: expect.stringContaining('the session runs under another launch now') });
    expect(p.sent.filter((m) => m['method'] === 'turn/interrupt' || m['method'] === 'thread/unsubscribe')).toEqual([]);
    // Under its own launch it ends the turn and leaves the thread.
    p.session.launchId = 'launch-1';
    expect(await p.runner.stop({ sessionId: 's1', shortId: 'thread-1', launchId: 'launch-1' }, 'operator')).toBeNull();
    expect(p.sent.filter((m) => m['method'] === 'turn/interrupt' || m['method'] === 'thread/unsubscribe').map((m) => m['method'])).toEqual(['turn/interrupt', 'thread/unsubscribe']);
  });

  it('checks as it reaches each starting session whether a stop began for its thread, and neither joins nor answers for one a stop began for meanwhile', async () => {
    let stopped = false;
    const p = setup((method, params) => {
      // A stop begins for s2's thread while the reconcile joins s1's.
      if (params['threadId'] === 'thread-1' && !stopped) {
        stopped = true;
        void p.runner.stop({ sessionId: 's2', shortId: 'thread-2' }, 'operator');
      }
      return method === 'thread/turns/list' ? { data: [{ items: [{ type: 'userMessage', clientId: 'vc-start-s1' }] }] } : { thread: { status: { type: 'idle' } } };
    });
    const a = { ...p.session, nativeSessionId: 'thread-1' };
    const b = { ...a, id: 's2', nativeSessionId: 'thread-2' };

    expect(await p.runner.reconcile([a, b])).toEqual([{ sessionId: 's1', started: { shortId: 'thread-1', nativeSessionId: 'thread-1' } }]);
    await vi.waitFor(() => expect(p.sent.filter(m => object(m['params'])['threadId'] === 'thread-2').map(m => m['method'])).toEqual(['thread/read', 'thread/unsubscribe']));
  });

  it('reconciles a confirmed start, refuses to resend an unconfirmed first prompt, and waits on unavailable history', async () => {
    const p = setup(method => method === 'thread/turns/list' ? { data: [{ items: [{ type: 'userMessage', clientId: 'vc-start-s1' }] }] } : { thread: { status: { type: 'idle' } } });
    expect(await p.runner.reconcile([p.session])).toEqual([{ sessionId: 's1', failed: 'The server stopped before Codex returned its thread ID.' }]);
    p.session.nativeSessionId = 'thread-1';
    expect(await p.runner.reconcile([p.session])).toEqual([{ sessionId: 's1', started: { shortId: 'thread-1', nativeSessionId: 'thread-1' } }]);
    const empty = setup(); empty.session.nativeSessionId = 'thread-2';
    expect((await empty.runner.reconcile([empty.session]))[0]).toHaveProperty('pending');
    empty.session.promptless = true; expect((await empty.runner.reconcile([empty.session]))[0]).toHaveProperty('started');
    const broken = setup(() => { throw new Error('unavailable'); }); broken.session.nativeSessionId = 'thread-3';
    expect((await broken.runner.reconcile([broken.session]))[0]).toHaveProperty('pending');
    expect(await broken.runner.observe([broken.session])).toEqual({ sessions: [{ sessionId:'s1', state:'failed', detail:'Error: unavailable' }] });
    expect(await broken.runner.stop({sessionId:'s1',shortId:'thread-3'},'operator')).toHaveProperty('error');
    expect(await broken.runner.start(broken.action)).toHaveProperty('error');
  });

  it('maps permission modes and thread waits without guessing liveness from elapsed time', () => {
    const network = (on: boolean) => ({ 'sandbox_workspace_write.network_access': on });
    expect(permissionOptions('acceptEdits')).toEqual({ approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write', config: network(false) });
    expect(permissionOptions('auto')).toEqual({ approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', config: network(true) });
    expect(permissionOptions('bypassPermissions')).toEqual({ approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access' });
    expect(threadState({type:'systemError'})).toEqual({state:'failed',detail:SYSTEM_ERROR});
    expect(threadState({type:'active',activeFlags:['waitingOnApproval']})).toEqual({state:'waiting',detail:PERMISSION_PROMPT});
    expect(threadState({type:'active',activeFlags:['waitingOnUserInput']})).toEqual({state:'waiting',detail:null});
    expect(threadState({type:'active'})).toEqual({state:'running',detail:null});
    expect(threadState({type:'idle'})).toEqual({state:'idle',detail:null});
    expect(threadState({type:'notLoaded'})).toEqual({state:'idle',detail:null});
    expect(threadState({type:'paused'})).toBeNull();
    expect(threadState({})).toBeNull();
  });

  it('treats an unknown thread status as not observed: no state change, and the read names the session unobserved', async () => {
    const p = setup(method => method === 'thread/start' ? { thread: { id: 'thread-1' } } : method === 'thread/turns/list' ? { data: [] } : { thread: { id: 'thread-1', status: { type: 'paused' } } });
    await p.runner.start(p.action); p.session.state = 'running'; p.session.stateDetail = null;
    p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
    expect(p.state).toHaveBeenLastCalledWith('s1', 'running', null);
    p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'paused' } } });
    expect(p.state).toHaveBeenCalledTimes(1);
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [], unobserved: ['s1'] });
    expect(p.state).toHaveBeenCalledTimes(1);
    expect(p.sent.some(m => m['method'] === 'thread/turns/list')).toBe(false);
  });

  it('keeps an unconfirmed initial send pending without ever submitting it twice', async () => {
    const p=setup(method=>method==='thread/start'?{thread:{id:'thread-1'}}:method==='turn/start'?undefined:method==='thread/turns/list'?{data:[]}:{thread:{status:{type:'idle'}}});
    expect(await p.runner.start(p.action)).toMatchObject({nativeSessionId:'thread-1',pending:expect.stringContaining('not confirmed')});
    expect((await p.runner.reconcile([p.session]))[0]).toHaveProperty('pending');
    expect(p.sent.filter(m=>m['method']==='turn/start')).toHaveLength(1);
  });

  it('does not let an optional name or skill lookup prevent a safe first send', async () => {
    const p=setup(method=>{if(method==='thread/start')return {thread:{id:'thread-1'}};if(method==='thread/name/set'||method==='skills/list')throw new Error('optional lookup failed');return {};});
    expect(await p.runner.start({...p.action,prompt:'/skill work'})).toEqual({nativeSessionId:'thread-1',shortId:'thread-1'});
    expect(p.sent.filter(m=>m['method']==='turn/start')).toHaveLength(1);
  });

  it('cancels a release when another turn started and leaves it subscribed without interrupting', async () => {
    const p=setup(()=>({thread:{status:{type:'active'}}}));
    expect(await p.runner.stop({sessionId:'s1',shortId:'thread-1'},'release')).toMatchObject({canceled:true});
    expect(p.sent.map(m=>m['method'])).toEqual(['initialize','initialized','thread/read']);
  });

  it('continues observing other threads when one was deleted, and skips historical ended threads', async () => {
    const p=setup((method,params)=>{if(params['threadId']==='missing')throw new Error('thread not found');return {thread:{status:{type:'active'}}};});
    p.session.nativeSessionId='missing';p.session.state='running';
    const good={...p.session,id:'s2',nativeSessionId:'thread-2'};
    const ended={...good,id:'s3',nativeSessionId:'historical',state:'ended' as const};
    expect(await p.runner.observe([p.session,good,ended])).toEqual({sessions:[{sessionId:'s2',state:'running',detail:null}]});
    expect(p.sent.some(m=>object(m['params'])['threadId']==='historical')).toBe(false);
  });

  describe('while the daemon shuts down', () => {
    /** Codex's refusal of a thread's join, start or turn as it shuts down (M211). */
    const DRAINING = { code: -32600, message: 'Server is draining; retry after reconnecting', data: { reason: 'serverShuttingDown' } };
    const RESTARTING = 'Codex is restarting and finishes its running turns first. Try again in a moment.';

    /** A session recorded running, whose daemon refuses to join its thread and gives its status and last turn as `now` says. */
    function draining() {
      const now = { status: 'active', turns: [{ id: 'turn-1', status: 'inProgress' }] as Json[], refuses: true, read: (): void => {} };
      const p = setup((method) => {
        if (now.refuses && ['thread/resume', 'thread/start', 'turn/start'].includes(method)) throw DRAINING;
        if (method === 'thread/turns/list') return { data: now.turns };
        if (method === 'thread/read') now.read();
        return { thread: { id: 'thread-1', status: { type: now.status } } };
      });

      Object.assign(p.session, { nativeSessionId: 'thread-1', state: 'running' });
      return { ...p, now };
    }

    it.each([
      ['completed', { state: 'idle', detail: null }],
      ['interrupted', { state: 'failed', detail: 'The turn was interrupted.' }],
    ])('keeps a turn running while it runs, and reads its end, %s, though the daemon still runs for another', async (ending, observed) => {
      const p = draining();

      expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'running', detail: null }] });
      Object.assign(p.now, { status: 'idle', turns: [{ id: 'turn-1', status: ending }] });
      expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', ...observed }] });
    });

    it('says nothing of a turn when the daemon is replaced during the read, until the thread is joined on the new one', async () => {
      const p = draining();

      // The new daemon has not loaded the thread, which reads as idle with no turn.
      Object.assign(p.now, { status: 'notLoaded', turns: [], read: () => p.disconnect() });
      expect(await p.runner.observe([p.session])).toEqual({ sessions: [], unobserved: ['s1'] });
      Object.assign(p.now, { read: () => {} });
      expect(await p.runner.observe([p.session])).toEqual({ sessions: [], unobserved: ['s1'] });
      Object.assign(p.now, { refuses: false, status: 'idle', turns: [{ id: 'turn-1', status: 'interrupted', error: null }] });
      expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'The turn was interrupted.' }] });
    });

    it('joins a thread this server never joined before sending to it, as the first message after a restart, on a daemon that has not loaded it', async () => {
      const loaded = new Set<string>();
      const p = setup((method, params) => {
        if (method === 'thread/resume') loaded.add(String(params['threadId']));
        if (method === 'turn/start' && !loaded.has(String(params['threadId']))) throw { code: -32600, message: `thread not found: ${String(params['threadId'])}` };
        return { thread: { id: 'thread-1', status: { type: 'idle' } } };
      });

      Object.assign(p.session, { nativeSessionId: 'thread-1', state: 'idle' });
      await p.runner.send('thread-1', 'm1', 'hello');
      expect(p.sent.map((m) => m['method']).filter((method) => method === 'thread/resume' || method === 'turn/start')).toEqual(['thread/resume', 'turn/start']);
    });

    it('says so for a start, a message and a join, which the Console needs, and keeps the words of any other refusal', async () => {
      const p = draining();

      expect(await p.runner.start(p.action)).toEqual({ error: expect.stringContaining(RESTARTING) });
      await expect(p.runner.send('thread-1', 'm1', 'hello')).rejects.toMatchObject({ message: RESTARTING, refused: true });
      await expect(p.runner.follow(p.session)).rejects.toThrow(RESTARTING);
      // Known for the connection until the daemon exits, which closes it.
      expect(p.appServer.restarting).toBe(true);
      p.disconnect();
      expect(p.appServer.restarting).toBe(false);
      const other = setup(() => { throw { code: -32600, message: 'Invalid request: missing field' }; });
      await expect(other.runner.send('thread-1', 'm1', 'hello')).rejects.toMatchObject({ message: 'Invalid request: missing field', refused: true });
    });
  });

  describe('a turn whose end this connection did not see', () => {
    /** A session recorded running on thread-1, whose resume announces the thread idle before its answer, as Codex does; its last turn ended `last`. */
    function reconnected(last: string) {
      const p = setup((method) => {
        if (method === 'thread/turns/list') return { data: [{ id: 'turn-1', status: last, error: null }] };
        if (method === 'thread/resume') p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'idle' } } });
        return { thread: { id: 'thread-1', status: { type: 'idle' } } };
      });
      const readRoster = vi.fn();

      p.runner.deps.readRoster = readRoster;
      Object.assign(p.session, { nativeSessionId: 'thread-1', state: 'running' });
      return { ...p, readRoster };
    }

    it.each([
      ['interrupted', { state: 'failed', detail: 'The turn was interrupted.' }],
      ['completed', { state: 'idle', detail: null }],
    ])('is read from the last turn, %s, not from the idle status a rejoin announces', async (last, observed) => {
      const p = reconnected(last);

      expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', ...observed }] });
      expect(p.sent.some((m) => m['method'] === 'thread/turns/list')).toBe(true);
      expect(p.state).not.toHaveBeenCalled();
    });

    it('is read from the last turn also for a start a stopped server left unconfirmed, whose reconcile rejoins the thread first', async () => {
      const p = reconnected('interrupted');

      Object.assign(p.session, { state: 'starting' });
      await p.runner.follow(p.session);
      expect(p.state).not.toHaveBeenCalled();
      Object.assign(p.session, { state: 'running' });
      expect(await p.runner.observe([p.session])).toEqual({ sessions: [{ sessionId: 's1', state: 'failed', detail: 'The turn was interrupted.' }] });
    });

    it("asks for a roster read at once when the conversation's rejoin comes first, and takes a turn followed live at its word", async () => {
      const p = reconnected('completed');

      await p.runner.follow(p.session);
      expect(p.state).not.toHaveBeenCalled();
      expect(p.readRoster).toHaveBeenCalledTimes(1);
      p.emit({ method: 'turn/started', params: { threadId: 'thread-1' } });
      p.emit({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'idle' } } });
      expect(p.state.mock.calls.map((call) => call.slice(0, 3))).toEqual([['s1', 'running', null], ['s1', 'idle', null]]);
      expect(p.readRoster).toHaveBeenCalledTimes(1);
    });
  });

  it('observes a released session that has not ended by its thread status, without subscribing, and still leaves out an ended one that is not active', async () => {
    const statuses: Record<string, Json> = { 'thread-1': { type: 'idle' }, 'thread-2': { type: 'notLoaded' }, 'thread-3': { type: 'idle' }, 'thread-4': { type: 'paused' }, 'thread-5': { type: 'active' }, 'thread-6': { type: 'active' } };
    const p = setup((method, params) => method === 'thread/turns/list' ? { data: [] } : { thread: { status: statuses[String(params['threadId'])] } });
    // Only an ended session is gated by revival, so the released ones are read although they could not be revived.
    p.runner.deps.canRevive = (session) => session.state === 'ended';
    const released = { ...p.session, nativeSessionId: 'thread-1', state: 'idle' as const, released: true };
    const unloaded = { ...released, id: 's2', nativeSessionId: 'thread-2' };
    const ended = { ...released, id: 's3', nativeSessionId: 'thread-3', state: 'ended' as const };
    const unknown = { ...released, id: 's4', nativeSessionId: 'thread-4' };
    const running = { ...released, id: 's5', nativeSessionId: 'thread-5', state: 'running' as const };
    const revived = { ...ended, id: 's6', nativeSessionId: 'thread-6' };
    expect(await p.runner.observe([released, unloaded, ended, unknown, running, revived])).toEqual({
      sessions: [{ sessionId: 's1', state: 'idle', detail: null }, { sessionId: 's2', state: 'idle', detail: null }, { sessionId: 's5', state: 'running', detail: null }, { sessionId: 's6', state: 'running', detail: null, launchId: expect.any(String) }],
      unobserved: ['s4'],
    });
    expect(p.sent.some(m => object(m['params'])['threadId'] === 'thread-3' && m['method'] === 'thread/read')).toBe(true);
    expect(p.sent.some(m => m['method'] === 'thread/resume')).toBe(false);
  });

  it('checks as it reaches each session whether a stop began for its thread, and neither joins nor reads one a stop began for while it read an earlier one', async () => {
    let stopped = false;
    const p = setup((method, params) => {
      // A stop begins for s2's thread while the read joins s1's.
      if (params['threadId'] === 'thread-1' && !stopped) {
        stopped = true;
        void p.runner.stop({ sessionId: 's2', shortId: 'thread-2' }, 'operator');
      }
      return method === 'thread/read' && params['threadId'] === 'thread-2' ? { thread: { status: { type: 'idle' } } } : { thread: { status: { type: 'active' } } };
    });
    const a = { ...p.session, nativeSessionId: 'thread-1', state: 'running' as const };
    const b = { ...a, id: 's2', nativeSessionId: 'thread-2', state: 'starting' as const };

    expect(await p.runner.observe([a, b])).toEqual({ sessions: [{ sessionId: 's1', state: 'running', detail: null }], unobserved: ['s2'] });
    // Only the stop wrote to s2's thread.
    await vi.waitFor(() => expect(p.sent.filter(m => object(m['params'])['threadId'] === 'thread-2').map(m => m['method'])).toEqual(['thread/read', 'thread/unsubscribe']));
  });

  it('neither joins nor reads a session whose thread a stop, begun before the read, left while the read joined an earlier one', async () => {
    let stopping: Promise<unknown> = Promise.resolve();
    let leave = (): void => {};
    const left = new Promise<void>((resolve) => { leave = resolve; });
    let stopRead = true;
    const p = setup((method, params) => {
      // The stop's read of s2's thread waits until the read reaches s1's, which in turn waits until the stop has left s2's thread.
      if (method === 'thread/read' && params['threadId'] === 'thread-2' && stopRead) {
        stopRead = false;
        return left.then(() => ({ thread: { status: { type: 'idle' } } }));
      }
      if (params['threadId'] === 'thread-1') {
        leave();
        return stopping.then(() => ({ thread: { status: { type: 'active' } } }));
      }
      return { thread: { status: { type: 'active' } } };
    });
    const a = { ...p.session, nativeSessionId: 'thread-1', state: 'running' as const };
    const b = { ...a, id: 's2', nativeSessionId: 'thread-2', state: 'starting' as const };
    stopping = p.runner.stop({ sessionId: 's2', shortId: 'thread-2' }, 'operator');
    await vi.waitFor(() => expect(p.sent.some(m => m['method'] === 'thread/read' && object(m['params'])['threadId'] === 'thread-2')).toBe(true), { interval: 1 });

    expect(await p.runner.observe([a, b])).toEqual({ sessions: [{ sessionId: 's1', state: 'running', detail: null }], unobserved: ['s2'] });
    expect(await stopping).toBeNull();
    // Only the stop wrote to s2's thread.
    expect(p.sent.filter(m => object(m['params'])['threadId'] === 'thread-2').map(m => m['method'])).toEqual(['thread/read', 'thread/unsubscribe']);
  });

  it("names a new thread whose rollout Codex has not written yet unobserved, so the roster read does not fail its turn", async () => {
    const rollout = '/home/ada/.codex/sessions/2026/12/07/rollout-2026-12-07T10-00-00-thread-1.jsonl';
    // Codex's refusal of a read a few milliseconds after the thread's first turn started (live check, 2026-12-07).
    const p = setup((method) => {
      if (method === 'thread/read') throw new Error(`failed to read thread: thread-store internal error: failed to read session metadata ${rollout}: rollout at ${rollout} is empty`);
      return method === 'thread/start' ? { thread: { id: 'thread-1' } } : {};
    });

    await p.runner.start(p.action);
    p.session.state = 'running';
    expect(await p.runner.observe([p.session])).toEqual({ sessions: [], unobserved: ['s1'] });
    expect(p.sent.filter((m) => m['method'] === 'thread/read')).toHaveLength(1);
  });

  it('names a session with a release pending unobserved without reading its thread, so the roster read leaves it to the release', async () => {
    const p = setup(() => ({ thread: { status: { type: 'idle' } } }));
    const releasing = { ...p.session, nativeSessionId: 'thread-1', state: 'idle' as const, releasing: true };
    expect(await p.runner.observe([releasing])).toEqual({ sessions: [], unobserved: ['s1'] });
    expect(p.sent.some(m => object(m['params'])['threadId'] === 'thread-1')).toBe(false);
  });

  it('rechecks the last turn after reconnect instead of keeping a failure from the previous connection', async () => {
    const p=setup(method=>method==='thread/start'?{thread:{id:'thread-1'}}:method==='thread/turns/list'?{data:[{id:'new',status:'completed'}]}:{thread:{status:{type:'idle'}}});
    await p.runner.start(p.action);p.session.state='running';
    p.emit({method:'turn/completed',params:{threadId:'thread-1',turn:{status:'failed',error:{message:'old failure'}}}});
    p.disconnect();expect(await p.runner.observe([p.session])).toEqual({sessions:[{sessionId:'s1',state:'idle',detail:null}]});
    const count=p.sent.filter(m=>m['method']==='thread/turns/list').length;
    await p.runner.observe([p.session]);expect(p.sent.filter(m=>m['method']==='thread/turns/list')).toHaveLength(count);
  });

  it('injects changed developer instructions once on a loaded thread and preserves the report contract', async () => {
    const p=setup();await p.runner.start(p.action);p.session.state='idle';
    p.runner.deps.currentInstructions=()=> 'Report to Volant Code with these commands: stage s1\nUpdated rules';
    p.disconnect();
    await Promise.all([p.runner.configure(p.session),p.runner.follow(p.session)]);
    const injections=p.sent.filter(m=>m['method']==='thread/inject_items');
    expect(injections).toHaveLength(1);
    expect(object(injections[0]!['params'])['items']).toEqual([{type:'message',role:'developer',content:[{type:'input_text',text:'Report to Volant Code with these commands: stage s1\nUpdated rules'}]}]);
    const restarted = new AppServerRunner(p.runner.deps);
    await restarted.follow(p.session);
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(1);
    restarted.deps.currentInstructions=()=> 'Changed after restart';
    await restarted.configure(p.session);
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(2);
  });

  it('resumes an ended thread with the start\'s folder, permissions and artifact folder but no model, and its changed instructions once', async () => {
    const p=setup();await p.runner.start(p.action);p.session.state='ended';
    p.runner.deps.resumeOptions=()=>({permissionMode:'auto'});
    p.runner.deps.currentInstructions=()=> 'contract and rules\n\nVoice rules';
    await p.runner.configure(p.session);
    const resume=p.sent.filter(m=>m['method']==='thread/resume');
    expect(resume).toHaveLength(1);
    // Codex loads the thread's model from its rollout (live check, codex-cli 0.174.0, 2026-12-10).
    expect(resume[0]!['params']).not.toHaveProperty('model');
    expect(resume[0]!['params']).toMatchObject({threadId:'thread-1',excludeTurns:true,cwd:p.session.cwd,approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:'workspace-write',config:{'sandbox_workspace_write.network_access':true,'shell_environment_policy.set.CLAUDE_ARTIFACTS_DIR':expect.stringContaining('1')}});
    expect(p.sent.filter(m=>m['method']==='thread/inject_items').map(m=>object(m['params'])['items'])).toEqual([[{type:'message',role:'developer',content:[{type:'input_text',text:'contract and rules\n\nVoice rules'}]}]]);
    // Joined, so the next follow reads the thread instead of resuming it again.
    await p.runner.follow(p.session);
    expect(p.sent.filter(m=>m['method']==='thread/resume')).toHaveLength(1);
    // Unchanged instructions are not given again, and a retired mode leaves the daemon's options alone.
    p.runner.deps.resumeOptions=()=>({permissionMode:'dontAsk'});
    await p.runner.configure(p.session);
    expect(p.sent.filter(m=>m['method']==='thread/resume').at(-1)!['params']).toEqual({threadId:'thread-1',excludeTurns:true});
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(1);
    p.session.nativeSessionId=null;
    await expect(p.runner.configure(p.session)).rejects.toThrow('no thread ID');
  });

  it('lets a writable thread write its artifact folder, even outside its working folder, and makes the folder on a resume too', async () => {
    const p=setup();const outside=mkdtempSync(join(tmpdir(), 'vc-artifacts-'));cleanup.push(() => rmSync(outside, { force: true, recursive: true }));
    p.runner.deps.artifactsDir=(_cwd, id)=>join(outside, `w${id}`);
    await p.runner.start({ ...p.action, permissionMode: 'auto' });
    const start=object(object(p.sent.find(m=>m['method']==='thread/start')!['params'])['config']);
    expect(start).toMatchObject({'shell_environment_policy.set.CLAUDE_ARTIFACTS_DIR':join(outside,'w1'),'sandbox_workspace_write.writable_roots':[join(outside,'w1')]});
    expect(readFileSync(join(outside,'w1','.gitignore'),'utf8')).toBe('*\n');
    // A full-access thread gets no writable root; a resume after the folder was set elsewhere makes that one.
    rmSync(join(outside,'w1'),{recursive:true});p.session.state='ended';
    p.runner.deps.resumeOptions=()=>({permissionMode:'bypassPermissions'});p.runner.deps.currentInstructions=()=>'contract and rules';
    await p.runner.configure(p.session);
    const resume=object(object(p.sent.filter(m=>m['method']==='thread/resume').at(-1)!['params'])['config']);
    expect(resume).not.toHaveProperty(['sandbox_workspace_write.writable_roots']);
    expect(readFileSync(join(outside,'w1','.gitignore'),'utf8')).toBe('*\n');
  });

  it('leaves a resumed ended thread unjoined, so the next follow rejoins it and the daemon replays pending requests', async () => {
    const p=setup();await p.runner.start(p.action);p.session.state='ended';
    await p.runner.resumeThread(p.session);
    expect(p.sent.filter(m=>m['method']==='thread/resume')).toHaveLength(1);
    p.session.state='idle';
    await p.runner.follow(p.session);
    expect(p.sent.filter(m=>m['method']==='thread/resume')).toHaveLength(2);
    await p.runner.follow(p.session);
    expect(p.sent.filter(m=>m['method']==='thread/resume')).toHaveLength(2);
  });

  it('treats an unsent socket read as a connection failure without marking running sessions failed', async () => {
    const p=setup();await p.runner.start(p.action);p.session.state='running';
    vi.spyOn(p.appServer,'request').mockRejectedValueOnce(new AppServerError('socket closing',false,true));
    expect(await p.runner.observe([p.session])).toEqual({error:'Error: socket closing'});
    expect(p.state).not.toHaveBeenCalled();
  });

  it('restores instructions after compaction once and detects a compaction missed during disconnection', async () => {
    let compactionId='compact-1';
    const p=setup(method=>method==='thread/start'?{thread:{id:'thread-1'}}:method==='thread/turns/list'?{data:[{items:[{type:'contextCompaction',id:compactionId}]}]}:{thread:{status:{type:'idle'}}});
    await p.runner.start(p.action);p.session.state='idle';
    p.runner.deps.currentInstructions=()=> 'contract and rules';
    p.emit({method:'item/completed',params:{threadId:'thread-1',item:{type:'contextCompaction',id:compactionId}}});
    const firstHistory=await p.runner.history('thread-1');
    await p.runner.restoreInstructions(p.session,firstHistory);
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(1);
    expect(threadOf(p.session)?.instructions?.compactionId).toBe('compact-1');
    await p.runner.restoreInstructions(p.session,await p.runner.history('thread-1'));
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(1);
    compactionId='compact-2';
    const restarted=new AppServerRunner(p.runner.deps);
    await restarted.restoreInstructions(p.session,await restarted.history('thread-1'));
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(2);
    expect(threadOf(p.session)?.instructions?.compactionId).toBe('compact-2');
    await restarted.restoreInstructions(p.session,firstHistory);
    expect(threadOf(p.session)?.instructions?.compactionId).toBe('compact-2');
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(2);
    p.session.state='ended';compactionId='compact-3';
    await restarted.restoreInstructions(p.session,await restarted.history('thread-1'));
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toHaveLength(2);
  });

  it('leaves a session that is not a thread alone when its native ID gets a compaction, giving it no instructions or record', async () => {
    const p=setup(method=>method==='thread/turns/list'?{data:[]}:{thread:{status:{type:'idle'}}});
    const legacy={...p.session,id:'s2',nativeSessionId:'exec-1',state:'idle',harnessRecord:null} as Session;
    const saveRecord=vi.fn();
    const runner=new AppServerRunner({...p.runner.deps,sessionByNative:()=>legacy,currentInstructions:()=>'contract and rules',saveRecord});
    await runner.history('exec-1');
    p.emit({method:'item/completed',params:{threadId:'exec-1',item:{type:'contextCompaction',id:'compact-1'}}});
    await runner.history('exec-1');
    expect(p.sent.filter(m=>m['method']==='thread/inject_items')).toEqual([]);
    expect(saveRecord).not.toHaveBeenCalled();
    expect(legacy.harnessRecord).toBeNull();
  });

  it('keeps history and Stop independent of a failed instruction refresh, then retries on rejoin', async () => {
    const p=setup(method=>{
      if(method==='thread/start')return {thread:{id:'thread-1'}};
      if(method==='thread/turns/list')return {data:[{items:[{type:'contextCompaction',id:'compact-1'}]}]};
      if(method==='thread/inject_items')throw new Error('inject refused');
      return {thread:{status:{type:'idle'}}};
    });
    await p.runner.start(p.action);p.session.state='idle';p.runner.deps.currentInstructions=()=> 'contract and rules';
    const log=vi.fn();p.runner.deps.log=log;
    const history=await p.runner.history('thread-1');
    await expect(p.runner.restoreInstructions(p.session,history)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('inject refused'));
    await expect(p.runner.history('thread-1')).resolves.toEqual(history);
    expect(await p.runner.stop({sessionId:'s1',shortId:'thread-1'},'operator')).toBeNull();
    await expect(p.runner.follow(p.session)).rejects.toThrow('inject refused');
    expect(p.sent.some(m=>m['method']==='thread/resume')).toBe(true);
  });
});

describe('report credentials at the daemon connection', () => {
  const sentinel = `vsc_${'P'.repeat(43)}`;

  it("starts the daemon without the server's report credential or artifact folder, so no thread inherits them (P7)", () => {
    const env = daemonEnvironment({ PATH: '/bin', VOLANT_SESSION_TOKEN: sentinel, CLAUDE_ARTIFACTS_DIR: '/art', KEEP: 'yes' }, { env: {}, codexHome: '/cx' }, { file: 'codex', args: [], program: 'codex' });

    expect(env).toMatchObject({ KEEP: 'yes', CODEX_HOME: '/cx' });
    expect(env).not.toHaveProperty('VOLANT_SESSION_TOKEN');
    expect(env).not.toHaveProperty('CLAUDE_ARTIFACTS_DIR');
  });

  it('logs proxy output by line, redacting a credential split across chunks, and echoes no credential in an error', () => {
    const logged: string[] = [];
    const write = lines((line) => logged.push(line));

    write(`first ${sentinel.slice(0, 20)}`);
    write(`${sentinel.slice(20)} end\n\nsecond`);
    write('\n');
    expect(logged).toEqual(['first vsc_[redacted] end', 'second']);
    expect(new AppServerError(`invalid config: ${sentinel}`, true).message).toBe('invalid config: vsc_[redacted]');
  });
});
