import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppServerRunner, codexInput, notMaterialized } from '../appServerRunner.js';
import { AppServer as RealAppServer, AppServerError, object } from '../appServer.js';
import type { AppServer, Json } from '../appServer.js';
import type { Session } from '@volant/domain/model';

const artifacts = mkdtempSync(join(tmpdir(), 'vc-artifacts-'));
const artifactsDir = (_cwd: string, workItemId: number) => join(artifacts, `w${workItemId}`);

afterAll(() => rmSync(artifacts, { recursive: true, force: true }));
const clean:Array<()=>void>=[];afterEach(()=>clean.splice(0).forEach(f=>f()));
describe('Codex structured inputs',()=>{
  it('attaches existing image mentions once, including quoted paths, while keeping ordinary text and file mentions',()=>{
    const dir=mkdtempSync(join(tmpdir(),'vc-input-'));clean.push(()=>rmSync(dir,{recursive:true,force:true}));
    mkdirSync(join(dir,'with space'));writeFileSync(join(dir,'with space','image.png'),'image');writeFileSync(join(dir,'note.txt'),'note');
    const text='Look at @"with space/image.png" and @"with space/image.png" with @note.txt and @missing.png';
    expect(codexInput(text,dir)).toEqual([{type:'text',text},{type:'localImage',path:join(dir,'with space','image.png')}]);
    expect(codexInput('plain text',dir)).toEqual([{type:'text',text:'plain text'}]);
  });
});

describe('whether a thread has a turn', () => {
  function runner(answer: (params: Json) => Json) {
    const request = vi.fn(async (_method: string, params: Json) => answer(params));
    const appServer = { request, ready: async () => ({}), listen: () => () => {}, generation: 0 } as unknown as AppServer;
    return { request, runner: new AppServerRunner({ appServer, session: () => null, sessions: () => [], created: () => {}, instructions: () => '', artifactsDir, state: () => {}, now: () => 0 }) };
  }

  it('reads one turn without its items, and counts a thread Codex has not materialized as having none', async () => {
    const one = runner(() => ({ data: [{ id: 't1' }] }));
    expect(await one.runner.hasTurns('thread-1')).toBe(true);
    expect(one.request).toHaveBeenCalledWith('thread/turns/list', { threadId: 'thread-1', limit: 1, itemsView: 'notLoaded' });
    expect(await runner(() => ({ data: [] })).runner.hasTurns('thread-1')).toBe(false);
    expect(await runner(() => { throw new AppServerError('thread thread-1 is not materialized yet; thread/turns/list is unavailable before first user message', true); }).runner.hasTurns('thread-1')).toBe(false);
    await expect(runner(() => { throw new AppServerError('The connection to Codex closed.'); }).runner.hasTurns('thread-1')).rejects.toThrow('The connection to Codex closed.');
  });

  it("reads no history for a thread Codex has not materialized, as before its first user message, and still fails for any other error", async () => {
    expect(await runner(() => { throw new AppServerError('thread thread-1 is not materialized yet; thread/turns/list is unavailable before first user message', true); }).runner.history('thread-1')).toEqual([]);
    expect(await runner(() => ({ data: [{ id: 't1' }] })).runner.history('thread-1')).toEqual([{ id: 't1' }]);
    await expect(runner(() => { throw new AppServerError('Codex refused the request.', true); }).runner.history('thread-1')).rejects.toThrow('Codex refused the request.');
    // A refusal names it; the same words from anything but Codex's answer do not.
    expect(notMaterialized(new AppServerError('thread/resume failed: no rollout found for thread id thread-1', true))).toBe(true);
    expect(notMaterialized(new AppServerError('thread thread-1 is not materialized yet'))).toBe(false);
    expect(notMaterialized(new Error('thread thread-1 is not materialized yet'))).toBe(false);
  });
});

describe("a thread's start settings", () => {
  it("keeps the daemon's first answer for the thread, not a later resume's, and falls back to the session's options", async () => {
    const answers: Record<string, Json> = {
      'thread/start': { thread: { id: 'thread-1' }, model: 'gpt-a', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'dangerFullAccess' } },
      'thread/resume': { thread: { id: 'thread-1' }, model: 'gpt-b', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: false } },
    };
    const request = vi.fn(async (method: string) => answers[method] ?? {});
    const appServer = { request, ready: async () => ({}), listen: () => () => {}, generation: 0 } as unknown as AppServer;
    const session = { id: 's1', workItemId: 1, cwd: 'D:/repo', nativeSessionId: 'thread-1', state: 'idle' } as never;
    const runner = new AppServerRunner({ appServer, session: () => session, sessions: () => [session], created: () => {}, instructions: () => '', artifactsDir, state: () => {}, now: () => 0, resumeOptions: () => ({ permissionMode: 'auto' }) });
    expect(runner.startSettings({ ...(session as object), nativeSessionId: 'thread-9' } as never)).toEqual({ model: null, effort: null, serviceTier: null, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', network: null, mode: 'default' });
    await runner.start({ sessionId: 's1', workItemId: 1, cwd: mkdtempSync(join(tmpdir(), 'vc-start-')), permissionMode: 'bypassPermissions', model: null, prompt: '', name: 'n' } as never);
    await runner.configure(session);
    expect(runner.startSettings(session)).toEqual({ model: 'gpt-a', effort: null, serviceTier: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access', network: null, mode: 'default' });
  });
});

describe('a start whose app-server cannot run', () => {
  it('fails without naming the local path, which only the log gets', async () => {
    const program = join(tmpdir(), 'gone', 'codex.exe');
    const spawnError = Object.assign(new Error(`spawn ${program} ENOENT`), { code: 'ENOENT', syscall: `spawn ${program}`, path: program });
    const denied = Object.assign(new Error(`spawn ${program} EACCES`), { code: 'EACCES', syscall: `spawn ${program}`, path: program });
    const logs: string[] = [];
    const start = (error: Error) => {
      const appServer = { request: async () => { throw error; }, ready: async () => ({}), listen: () => () => {}, generation: 0 } as unknown as AppServer;
      const runner = new AppServerRunner({ appServer, session: () => null, sessions: () => [], created: () => {}, instructions: () => '', artifactsDir, state: () => {}, now: () => 0, log: (line) => logs.push(line) });
      return runner.start({ sessionId: 's1', workItemId: 1, cwd: tmpdir(), permissionMode: 'auto', model: null, prompt: 'go', name: 'n' } as never);
    };

    expect(await start(spawnError)).toEqual({ error: 'Codex was not found. Install Codex, or set its path in Settings.', missing: true });
    const other = await start(denied);
    expect(other).toEqual({ error: expect.any(String) });
    expect(JSON.stringify(other)).not.toContain(program);
    expect(logs.filter((line) => line.includes(program))).toHaveLength(2);
  });
});

describe('a turn that carries a switch (M193)', () => {
  it("sends the switch on turn/start and moves the thread's start settings to it, back when Codex refuses the turn", async () => {
    let refuse = false;
    const request = vi.fn(async (method: string, _params?: Json): Promise<Json> => {
      if (method === 'turn/start' && refuse) throw new AppServerError('Codex refused it.', true);
      return method === 'thread/start' ? { thread: { id: 'thread-1' }, model: 'gpt-a', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'dangerFullAccess' } } : {};
    });
    const appServer = { request, ready: async () => ({}), listen: () => () => {}, generation: 0 } as unknown as AppServer;
    const session = { id: 's1', workItemId: 1, cwd: 'D:/repo', nativeSessionId: 'thread-1', state: 'idle' } as never;
    const runner = new AppServerRunner({ appServer, session: () => session, sessions: () => [session], sessionByNative: () => session, created: () => {}, instructions: () => '', artifactsDir, state: () => {}, now: () => 0 });

    await runner.start({ sessionId: 's1', workItemId: 1, cwd: mkdtempSync(join(tmpdir(), 'vc-start-')), permissionMode: 'bypassPermissions', model: null, prompt: '', name: '' } as never);
    refuse = true;
    await expect(runner.send('thread-1', 'm1', 'hi', [], 'D:/repo', undefined, { model: 'gpt-b', effort: 'high' })).rejects.toThrow('Codex refused it.');
    expect(runner.startSettings(session)).toMatchObject({ model: 'gpt-a', effort: null });
    refuse = false;
    await runner.send('thread-1', 'm2', 'hi', [], 'D:/repo', undefined, { model: 'gpt-b', effort: 'high', serviceTier: null });
    expect(request).toHaveBeenLastCalledWith('turn/start', expect.objectContaining({ threadId: 'thread-1', model: 'gpt-b', effort: 'high', serviceTier: null }), expect.any(Function));
    expect(runner.startSettings(session)).toMatchObject({ model: 'gpt-b', effort: 'high' });
  });
});

describe("a thread's report credential", () => {
  function delivery(state: 'running' | 'ended' = 'running', folder = mkdtempSync(join(tmpdir(), 'vc-key-'))) {
    clean.push(() => rmSync(folder, { recursive: true, force: true }));
    const sent: Json[] = [];
    const issued: string[] = [];
    const settled: string[] = [];
    const silent = { resume: false, written: () => {} };
    let disconnect = (_error: string): void => {};
    const pinger = { ping: async (): Promise<boolean> => true };
    const connect = vi.fn(async (receive: (message: Json) => void, closed: (error: string) => void) => {
      disconnect = closed;
      return {
        close: () => {},
        ping: () => pinger.ping(),
        send(message: Json) {
          if (message['method'] === undefined || message['id'] === undefined) return;
          sent.push(message);
          if (message['method'] === 'thread/resume' && silent.resume) return silent.written();
          const result = message['method'] === 'thread/start' ? { thread: { id: 'thread-1' } } : { thread: { id: 'thread-1', status: { type: 'idle' } } };
          queueMicrotask(() => receive({ id: message['id'], result }));
        },
      };
    });
    const appServer = new RealAppServer({ launch: () => ({ file: 'unused', args: [], program: 'unused' }), codexHome: '/test', env: {}, log: () => {}, connect, timeoutMs: 40 });
    clean.push(() => appServer.close());
    const session = { id: 's1', workItemId: 1, harness: 'codex', cwd: 'D:/repo', nativeSessionId: 'thread-1', launchId: 'L1', state, released: false } as Session;

    const runner = new AppServerRunner({
      appServer, session: () => session, sessions: () => [session], created: () => {}, instructions: () => '', artifactsDir, state: () => {}, now: () => 0,
      credentials: {
        folder,
        port: {
          issue: (sessionId, expected, pending, value) => (issued.push(`${sessionId} ${expected}→${pending}`), value!),
          settle: (sessionId, value) => void settled.push(`${sessionId} ${value}`),
        },
      },
    });
    const token = (method: string): unknown[] => sent.filter((one) => one['method'] === method).map((one) => object(object(one['params'])['config'])['shell_environment_policy.set.VOLANT_SESSION_TOKEN']);

    return { runner, session, folder, sent, issued, settled, silent, token, pinger, disconnect: () => disconnect('connection lost') };
  }

  it('refuses a damaged key before sending a credential', async () => {
    const d = delivery();
    writeFileSync(join(d.folder, 'codex-credential.key'), '');
    await expect(d.runner.follow(d.session)).rejects.toThrow('Invalid Codex credential key');
    expect(d.issued).toEqual([]);
  });

  it("sends the launch credential with the start and the first join on each connection, settled under the session's launch, and none on a redundant join", async () => {
    const d = delivery();

    await d.runner.start({ sessionId: 's1', workItemId: 1, cwd: mkdtempSync(join(tmpdir(), 'vc-start-')), permissionMode: 'auto', model: null, prompt: '', name: '', launchId: 'L1' } as never);
    const [first] = d.token('thread/start');
    expect(first).toMatch(/^vsc_[A-Za-z0-9_-]{43}$/);

    const restarted = delivery('running', d.folder);
    await restarted.runner.follow(restarted.session);
    expect(restarted.token('thread/resume')).toEqual([first]);
    expect(restarted.settled).toEqual([`s1 ${first}`]);

    // Joining before /compact on Volant Code's own subscription sends nothing, which Codex would ignore (Y1).
    await d.runner.configure(d.session);
    expect(d.token('thread/resume')).toEqual([undefined]);

    d.disconnect();
    await d.runner.follow(d.session);
    expect(d.token('thread/resume')).toEqual([undefined, first]);
    expect(d.issued).toEqual(['s1 L1→L1', 's1 L1→L1']);
    expect(d.settled).toEqual([`s1 ${first}`]);
  });

  it('sends the credential with a join whose connection check found the daemon gone (M203)', async () => {
    let now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    clean.push(() => vi.restoreAllMocks());
    const d = delivery();

    await d.runner.follow(d.session);
    const [first] = d.token('thread/resume');
    expect(first).toMatch(/^vsc_/);

    // The daemon restarted while the connection was quiet: the check before the join finds it closed, and the join goes on a new connection.
    now += 5_000;
    d.pinger.ping = async () => { d.disconnect(); throw new AppServerError('The connection to Codex closed.', false, true); };
    await d.runner.configure(d.session);
    expect(d.token('thread/resume')).toEqual([first, first]);

    // A follow reads a thread joined on a connection that answers its check, and rejoins one joined on a connection the check found lost.
    const lost = d.pinger.ping;
    d.pinger.ping = async () => true;
    now += 5_000;
    await d.runner.follow(d.session);
    expect(d.sent.at(-1)?.['method']).toBe('thread/read');
    d.pinger.ping = lost;
    now += 5_000;
    await d.runner.follow(d.session);
    expect(d.sent.at(-1)?.['method']).toBe('thread/resume');
    expect(d.token('thread/resume')).toEqual([first, first, first]);
  });

  it("joins an ended session's thread with one credential for the launch its resume holds it under, sends none on the follow after, and carries none across a stop", async () => {
    const d = delivery('ended');

    await d.runner.resumeThread(d.session, undefined, 'L2');
    await d.runner.follow(d.session);
    expect(d.token('thread/resume')).toEqual([expect.stringMatching(/^vsc_/), undefined]);
    expect(d.issued).toEqual(['s1 L1→L2']);
    // The `resumed` that holds the session under L2 confirms it, not the join.
    expect(d.settled).toEqual([]);

    expect(await d.runner.stop({ sessionId: 's1', shortId: 'thread-1' }, 'operator')).toBeNull();
    await d.runner.resumeThread(d.session, undefined, 'L3');
    const [first, , next] = d.token('thread/resume');
    expect(next).toMatch(/^vsc_/);
    expect(next).not.toBe(first);
  });

  it('sends the same credential again after a lost answer on the same or a new connection', async () => {
    const d = delivery();

    d.silent.resume = true;
    await expect(d.runner.follow(d.session)).rejects.toThrow('did not answer');
    d.silent.resume = false;
    await d.runner.follow(d.session);
    const [first] = d.token('thread/resume');
    expect(first).toMatch(/^vsc_/);
    expect(d.token('thread/resume')).toEqual([first, first]);
    expect(d.issued).toEqual(['s1 L1→L1', 's1 L1→L1']);

    d.disconnect();
    await d.runner.follow(d.session);
    expect(d.token('thread/resume')).toEqual([first, first, first]);
  });

  it('sends a new credential after a stop, never one a lost answer left before it', async () => {
    const d = delivery();

    d.silent.resume = true;
    await expect(d.runner.follow(d.session)).rejects.toThrow('did not answer');
    d.silent.resume = false;
    expect(await d.runner.stop({ sessionId: 's1', shortId: 'thread-1' }, 'operator')).toBeNull();
    await d.runner.resumeThread(d.session, undefined, 'L2');
    const [first, next] = d.token('thread/resume');
    expect(next).toMatch(/^vsc_/);
    expect(next).not.toBe(first);
    expect(d.issued).toEqual(['s1 L1→L1', 's1 L1→L2']);
  });

  it('runs concurrent joins one at a time, so only the first sends a credential', async () => {
    const d = delivery();

    await Promise.all([d.runner.follow(d.session), d.runner.configure(d.session)]);
    expect(d.token('thread/resume')).toEqual([expect.stringMatching(/^vsc_/), undefined]);
    expect(d.issued).toHaveLength(1);
  });

  it('settles nothing for a join a Stop refused before its write, or whose connection was lost after it', async () => {
    const d = delivery();

    await expect(d.runner.configure(d.session, () => 'The session was stopped.')).rejects.toThrow('The session was stopped.');
    d.silent.resume = true;
    const written = new Promise<void>((resolve) => (d.silent.written = resolve));
    const lost = d.runner.follow(d.session);

    await written;
    d.disconnect();
    await expect(lost).rejects.toThrow('connection lost');
    expect(d.settled).toEqual([]);
  });
});
