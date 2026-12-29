import { t } from '@volant/shared/language/serverTexts';
import { afterEach, describe, expect, it } from 'vitest';
import { Attachment, HolderClient, HolderError, Viewer } from '../client.js';
import type { PipeTail, TailOptions } from '../client.js';
import { DATA_CHUNK_BYTES, STDERR_TAIL_CHARS } from '../protocol.js';
import type { SpawnRequest } from '../protocol.js';
import { FakePipe } from './fakePipe.js';
import { TOKEN, startHost, until } from './hostFixtures.js';
import type { TestHost } from './hostFixtures.js';
import { Raw } from './protocolClient.js';

interface PipeHost extends TestHost {
  pipes: FakePipe[];
}

let current: PipeHost | null = null;
const clients: Array<{ close(): void }> = [];

afterEach(async () => {
  clients.splice(0).forEach((client) => client.close());
  await current?.host.close();
  current = null;
});

/** A host whose pipe programs are fakes; the tree kill closes the program with the pid. */
async function started(options: Parameters<typeof startHost>[0] = {}): Promise<PipeHost> {
  const pipes: FakePipe[] = [];
  let nextPid = 5000;
  const state = (await startHost({
    spawnPipe: (file, args, pipeOptions) => {
      if (file === 'missing') {
        return Promise.reject(new Error('spawn missing ENOENT'));
      }

      const pipe = new FakePipe(nextPid++, file, args, pipeOptions);

      pipes.push(pipe);

      return Promise.resolve(pipe);
    },
    killTree: (pid) => {
      state.killed.push(pid);
      pipes.find((pipe) => pipe.pid === pid)?.close(1);
      state.ptys.find((pty) => pty.pid === pid)?.exit(1);

      return Promise.resolve(null);
    },
    ...options,
  })) as PipeHost;

  state.pipes = pipes;
  current = state;

  return state;
}

const pipeRequest = (session: string, launch: string): SpawnRequest => ({
  session,
  label: `label-${session}`,
  owner: { session, workItemId: 1, key: null, nativeSessionId: null, role: 'agent', launch },
  file: 'claude',
  args: ['-p'],
  cwd: 'D:/work',
  env: { A: '1' },
  io: 'pipe',
});

async function connect(port: number): Promise<HolderClient> {
  const client = await HolderClient.connect({ port, token: TOKEN });

  clients.push(client);

  return client;
}

/** A tail that records what it receives. */
async function follow(client: HolderClient, session: string, launch: string, after: number | null, extra: Partial<TailOptions> = {}): Promise<{ tail: PipeTail; events: string[]; lines: Array<[number, string]>; closed: Array<HolderError | null> }> {
  const events: string[] = [];
  const lines: Array<[number, string]> = [];
  const closed: Array<HolderError | null> = [];
  const tail = await client.tail({
    session,
    launch,
    after,
    onLine: (seq, line) => {
      lines.push([seq, line]);
      events.push(`line ${seq}`);
    },
    onGap: (first) => events.push(`gap ${first}`),
    onReplayed: () => events.push('replayed'),
    onExit: (exitCode, stderr) => events.push(`exit ${exitCode} ${stderr}`),
    onClose: (error) => closed.push(error),
    ...extra,
  });

  clients.push(tail);

  return { tail, events, lines, closed };
}

describe('pipe programs', () => {
  it('spawns a pipe program with its file, arguments, folder and environment, and lists it as one', async () => {
    const state = await started();
    const client = await connect(state.port);

    expect(await client.spawn(pipeRequest('s1', 'L1'))).toEqual({ session: 's1', pid: 5000 });
    expect(state.pipes[0]).toMatchObject({ file: 'claude', args: ['-p'], options: { cwd: 'D:/work', env: { A: '1' } } });
    expect(await client.list()).toEqual([expect.objectContaining({ session: 's1', pid: 5000, io: 'pipe', exitedAt: null, owner: expect.objectContaining({ launch: 'L1' }) })]);
    expect((await client.list())[0]).not.toHaveProperty('stderr');
  });

  it('refuses a pipe spawn without a launch, one it cannot start, and one on a holder with no pipe support', async () => {
    const state = await started();
    const raw = await Raw.ready(state.port);

    raw.send({ type: 'spawn', id: 1, session: 's1', label: 'l', file: 'claude', args: [], cwd: 'D:/work', env: {}, io: 'pipe' });
    expect(await raw.until((m) => m.type === 'error')).toEqual({ type: 'error', message: 'Invalid spawn message.' });

    const client = await connect(state.port);

    await expect(client.spawn({ ...pipeRequest('s2', 'L1'), file: 'missing' })).rejects.toThrow('missing could not be started: spawn missing ENOENT');
    expect(await client.list()).toEqual([]);

    const plain = await startHost();
    const other = await connect(plain.port);

    await expect(other.spawn(pipeRequest('s3', 'L1'))).rejects.toThrow('This terminal host cannot hold pipe programs.');
    await plain.host.close();
  });

  it('refuses a second spawn under a live session ID whatever kind holds it', async () => {
    const state = await started();
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    await expect(client.spawn({ session: 's1', label: 'l', file: 'claude', args: [], cwd: 'D:/work', env: {}, cols: 80, rows: 24 })).rejects.toThrow('Session s1 is already held.');
    await client.spawn({ session: 's2', label: 'l', file: 'claude', args: [], cwd: 'D:/work', env: {}, cols: 80, rows: 24 });
    await expect(client.spawn(pipeRequest('s2', 'L1'))).rejects.toThrow('Session s2 is already held.');
  });

  it('writes to stdin only under the program launch, with no key or revision', async () => {
    const state = await started();
    const client = await connect(state.port);
    const raw = await Raw.ready(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    await client.writePipe('s1', 'L1', '{"type":"user"}\n');
    expect(state.pipes[0]!.written).toEqual(['{"type":"user"}\n']);

    await expect(client.writePipe('s1', 'L0', 'late')).rejects.toThrow('No session s1 is held under launch L0.');
    await expect(client.write('s1', 'typed')).rejects.toThrow('Session s1 is a pipe program: a write names its launch and takes no key or revision.');
    raw.send({ type: 'write', id: 7, session: 's1', data: 'x', launch: 'L1', key: true });
    expect(await raw.until((m) => m.re === 7)).toMatchObject({ type: 'error', message: expect.stringContaining('takes no key') });
    expect(state.pipes[0]!.written).toEqual(['{"type":"user"}\n']);

    state.pipes[0]!.writeError = new Error('write EPIPE');
    await expect(client.writePipe('s1', 'L1', 'x')).rejects.toThrow('Session s1 did not take the input: write EPIPE');
    expect((await client.list())[0]!.lastInputAt).not.toBeNull();
  });

  it('refuses the terminal operations on a pipe program and the pipe operations on a terminal', async () => {
    const state = await started();
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    await client.spawn({ session: 't1', label: 'l', file: 'claude', args: [], cwd: 'D:/work', env: {}, cols: 80, rows: 24, owner: { session: 't1', workItemId: 1, key: null, nativeSessionId: null, role: 'agent', launch: 'L1' } });

    await expect(client.screen('s1')).rejects.toThrow('Session s1 is not a terminal.');
    await expect(client.snapshot('s1', 0)).rejects.toThrow('Session s1 is not a terminal.');
    await expect(client.size('s1', 80, 24)).rejects.toThrow('Session s1 is not a terminal.');

    const refusals: Array<string | null> = [];
    const attachment = await Attachment.open({ port: state.port, token: TOKEN, session: 's1', cols: 80, rows: 24, onData: () => undefined, onClose: (error) => refusals.push(error?.message ?? null) });

    clients.push(attachment);
    await until(() => expect(refusals).toEqual(['Session s1 is not a terminal.']));

    const viewer = await Viewer.open({ port: state.port, token: TOKEN, session: 's1', onSize: () => undefined, onData: () => undefined, onClose: (error) => refusals.push(error?.message ?? null) });

    clients.push(viewer);
    await until(() => expect(refusals).toEqual(['Session s1 is not a terminal.', 'Session s1 is not a terminal.']));

    await expect(client.ack('t1', 'L1', 0)).rejects.toThrow('Session t1 is not a pipe program.');
    await expect(client.ack('nope', 'L1', 0)).rejects.toThrow('No session nope is held.');

    const tail = await follow(client, 't1', 'L1', null);

    await until(() => expect(tail.closed).toEqual([expect.objectContaining({ message: 'Session t1 is not a pipe program.' })]));

    // A terminal write that names another launch is refused as a kill that names one is; one that names none is not.
    const raw = await Raw.ready(state.port);

    raw.send({ type: 'write', id: 3, session: 't1', data: 'x', launch: 'L0' });
    expect(await raw.until((m) => m.re === 3)).toEqual({ type: 'error', re: 3, message: 'No session t1 is held under launch L0.' });
    raw.send({ type: 'write', id: 4, session: 't1', data: 'x', launch: 'L1' });
    expect(await raw.until((m) => m.re === 4)).toMatchObject({ type: 'written' });
    expect(await client.write('t1', 'y')).toMatchObject({ rev: 2 });
    expect(state.ptys[0]!.writes).toEqual(['x', 'y']);
  });

  it('numbers stdout lines from 1 per launch, replays them after a seq, then streams new lines', async () => {
    const state = await started();
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.out('one\ntw');
    state.pipes[0]!.out('o\nthree\n');

    const from1 = await follow(client, 's1', 'L1', 1);

    await until(() => expect(from1.events).toEqual(['line 2', 'line 3', 'replayed']));
    state.pipes[0]!.out('four\n\n');
    await until(() => expect(from1.lines).toEqual([[2, 'two'], [3, 'three'], [4, 'four'], [5, '']]));

    // The next launch under the same ID starts at 1, and the ended launch's operations are refused.
    state.pipes[0]!.close(0);
    await until(() => expect(from1.events.at(-1)).toBe('exit 0 '));
    await client.spawn(pipeRequest('s1', 'L2'));
    state.pipes[1]!.out('first of L2\n');

    const next = await follow(client, 's1', 'L2', null);

    await until(() => expect(next.lines).toEqual([[1, 'first of L2']]));
    await expect(client.writePipe('s1', 'L1', 'x')).rejects.toThrow('No session s1 is held under launch L1.');
    await expect(client.ack('s1', 'L1', 1)).rejects.toThrow('No session s1 is held under launch L1.');

    const old = await follow(client, 's1', 'L1', 0);

    await until(() => expect(old.closed).toEqual([expect.objectContaining({ message: 'No session s1 is held under launch L1.' })]));
  });

  it('keeps every line above the floor while no client tails, and replays from the floor to a client that names no seq', async () => {
    const state = await started({ pipeKeepBytes: 4 });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.out('queued\nstarted\nresult\n');
    await client.ack('s1', 'L1', 1);
    await expect(client.ack('s1', 'L1', 9)).rejects.toThrow('Line 9 has not been written; the last line is 3.');

    const restarted = await follow(client, 's1', 'L1', null);

    await until(() => expect(restarted.events).toEqual(['line 2', 'line 3', 'replayed']));
    expect(restarted.lines).toEqual([[2, 'started'], [3, 'result']]);
  });

  it('drops lines above the floor past the cap and tells the replay and the live tail where lines are missing', async () => {
    const state = await started({ pipeKeepBytes: 1, pipeCapBytes: 12 });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));

    const live = await follow(client, 's1', 'L1', null);

    await until(() => expect(live.events).toEqual(['replayed']));
    state.pipes[0]!.out('aaaa\nbbbb\ncccc\n');
    state.pipes[0]!.out('this line is longer than the cap\ndddd\n');
    await until(() => expect(live.events).toEqual(['replayed', 'line 1', 'line 2', 'line 3', 'gap 5', 'line 5']));

    const late = await follow(client, 's1', 'L1', 0);

    // Line 4 was too long to keep and lines 1 to 2 passed the cap, so the replay starts at 3 with a gap before it.
    await until(() => expect(late.events).toEqual(['gap 3', 'line 3', 'gap 5', 'line 5', 'replayed']));
  });

  it('sends a line longer than a message in parts that the tail joins', async () => {
    const state = await started();
    const client = await connect(state.port);
    const long = `{"text":"${'é'.repeat(DATA_CHUNK_BYTES)}"}`;

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.out(`${long}\nshort\n`);

    const raw = await Raw.ready(state.port);

    raw.send({ type: 'tail', session: 's1', launch: 'L1', after: null });
    await raw.until((m) => m.type === 'tailed');
    expect(raw.messages.filter((m) => m.type === 'line' && m.seq === 1).map((m) => m.more)).toEqual([true, true, undefined]);

    const tail = await follow(client, 's1', 'L1', null);

    await until(() => expect(tail.lines.map(([seq, line]) => [seq, line.length])).toEqual([[1, long.length], [2, 5]]));
    expect(tail.lines[0]![1]).toBe(long);
  });

  it('sends the lines that arrive during a slow replay after it, once, in order, and the exit after them', async () => {
    const state = await started();
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.out(`${'x'.repeat(1024 * 1024)}\n`.repeat(8));

    const raw = await Raw.ready(state.port);

    // The client reads nothing while the holder writes the replay, so its socket fills and the replay waits.
    raw.socket.pause();
    raw.send({ type: 'tail', session: 's1', launch: 'L1', after: null });
    // The replay has begun once its first bytes wait unread.
    await until(() => expect(raw.socket.readableLength).toBeGreaterThan(0));
    state.pipes[0]!.out('during 1\nduring 2\n');
    await client.ack('s1', 'L1', 9);
    state.pipes[0]!.err('bye');
    state.pipes[0]!.close(3);
    raw.socket.resume();
    await raw.until((m) => m.type === 'exited');

    const order = raw.messages.filter((m) => m.type !== 'welcome').map((m) => (m.type === 'line' ? `line ${String(m.seq)}${m.more === true ? '+' : ''}` : String(m.type)));

    expect(order.filter((one) => !one.endsWith('+'))).toEqual(['line 1', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7', 'line 8', 'tailed', 'line 9', 'line 10', 'exited']);
    expect(raw.messages.at(-1)).toEqual({ type: 'exited', exitCode: 3, stderr: 'bye' });
    await raw.untilClosed();
  });

  it('drops a tail that does not read the lines that arrive during its replay, and keeps the program', async () => {
    const state = await started({ clientQueueBytes: 1024 });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.out(`${'x'.repeat(1024 * 1024)}\n`.repeat(4));

    const raw = await Raw.ready(state.port);

    raw.socket.pause();
    raw.send({ type: 'tail', session: 's1', launch: 'L1', after: null });
    // The replay has begun once its first bytes wait unread.
    await until(() => expect(raw.socket.readableLength).toBeGreaterThan(0));
    state.pipes[0]!.out(`${'y'.repeat(2048)}\n`);
    raw.socket.resume();
    await raw.untilClosed();
    expect((await client.list())[0]).toMatchObject({ session: 's1', exitedAt: null });
  });

  it('drops a tail whose blocked replay queues many empty lines, which cost their frames', async () => {
    const state = await started({ clientQueueBytes: 4096 });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.out(`${'x'.repeat(1024 * 1024)}\n`.repeat(4));

    const raw = await Raw.ready(state.port);

    raw.socket.pause();
    raw.send({ type: 'tail', session: 's1', launch: 'L1', after: null });
    await until(() => expect(raw.socket.readableLength).toBeGreaterThan(0));
    state.pipes[0]!.out('\n'.repeat(200));
    raw.socket.resume();
    await raw.untilClosed();
    expect((await client.list())[0]).toMatchObject({ session: 's1', exitedAt: null });
  });

  it('counts any stdout or stderr as output, not only complete lines', async () => {
    let now = 1000;
    const state = await started({ now: () => now });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    now = 2000;
    state.pipes[0]!.out('partial');
    expect((await client.list())[0]!.lastOutputAt).toBe(2000);
    now = 3000;
    state.pipes[0]!.err('warning');
    expect((await client.list())[0]!.lastOutputAt).toBe(3000);
  });

  it('cuts the end of stderr without half of a surrogate pair', async () => {
    const state = await started();
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.err(`😀${'a'.repeat(STDERR_TAIL_CHARS - 1)}`);

    const stderr = (await client.list())[0]!.stderr!;

    expect(stderr).toBe('a'.repeat(STDERR_TAIL_CHARS - 1));
  });

  it('does not kill the tree of a program whose own process has exited while a descendant holds its output, and reports the exit once it closes', async () => {
    const logs: string[] = [];
    const state = await started({ closeGraceMs: 50, log: (line) => logs.push(line) });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    // The program exits at the end of its input, but its output stays open past the grace.
    state.pipes[0]!.onEnd = (pipe) => {
      pipe.exit();
      setTimeout(() => pipe.close(0, true), 200);
    };
    expect(await client.kill('s1', 'L1')).toBe(0);
    expect(state.killed).toEqual([]);
    expect(logs).toEqual(['Session s1 exited while a process it started kept its output open; that process may still run.']);
  });

  it('replays a line whole to a client that reconnects after reading only part of it', async () => {
    const state = await started();
    const client = await connect(state.port);
    const long = 'z'.repeat(DATA_CHUNK_BYTES * 2);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.out(`${long}\n`);

    const raw = await Raw.ready(state.port);

    raw.send({ type: 'tail', session: 's1', launch: 'L1', after: null });
    await raw.until((m) => m.type === 'line' && m.more === true);
    raw.socket.destroy();

    // The last line it completed was none, so it tails after 0.
    const again = await follow(client, 's1', 'L1', 0);

    await until(() => expect(again.lines.map(([seq, line]) => [seq, line.length])).toEqual([[1, long.length]]));
  });

  it('keeps the end of stderr, and serves it with the list and the exit', async () => {
    const state = await started();
    const client = await connect(state.port);
    const watched: unknown[] = [];

    await client.watch((event) => watched.push(event));
    await client.spawn(pipeRequest('s1', 'L1'));

    const tail = await follow(client, 's1', 'L1', null);

    state.pipes[0]!.err('a'.repeat(STDERR_TAIL_CHARS));
    state.pipes[0]!.err('Error: not logged in');
    await until(async () => expect((await client.list())[0]!.stderr).toHaveLength(STDERR_TAIL_CHARS));
    expect((await client.list())[0]!.stderr!.endsWith('Error: not logged in')).toBe(true);

    state.pipes[0]!.out('unterminated');
    state.pipes[0]!.close(1);
    await until(() => expect(tail.events.at(-1)).toMatch(/^exit 1 a+Error: not logged in$/));
    expect(tail.lines).toEqual([[1, 'unterminated']]);
    // The tail hears of the exit before its stream closes, so its close is awaited too.
    await until(() => expect(tail.closed).toEqual([null]));
    await until(() => expect(watched).toEqual([{ type: 'exited', session: 's1', exitCode: 1, stderr: expect.stringMatching(/Error: not logged in$/) }]));

    // An exited program's lines stay for a tail, which then hears of the exit.
    const after = await follow(client, 's1', 'L1', null);

    await until(() => expect(after.events).toEqual(['line 1', 'replayed', expect.stringMatching(/^exit 1 /)]));
  });

  it('ends a pipe program by closing its stdin, and kills its process tree when it does not exit within the grace', async () => {
    const state = await started({ closeGraceMs: 50 });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    state.pipes[0]!.onEnd = (pipe) => pipe.close(0);
    expect(await client.kill('s1', 'L1')).toBe(0);
    expect(state.killed).toEqual([]);

    await client.spawn(pipeRequest('s2', 'L1'));
    // Background work keeps a program running after the end of its input.
    expect(await client.kill('s2')).toBe(1);
    expect(state.pipes[1]!.ended).toBe(true);
    expect(state.killed).toEqual([5001]);
    await expect(client.writePipe('s2', 'L1', 'x')).rejects.toThrow('Session s2 has ended.');
  });

  it('ends pipe programs with the others when the holder exits', async () => {
    const state = await started({ closeGraceMs: 50 });
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));
    await state.host.endAll();
    expect(state.pipes[0]!.ended).toBe(true);
    expect(state.killed).toEqual([5000]);
    await expect(client.spawn(pipeRequest('s2', 'L1'))).rejects.toThrow('The terminal host is exiting.');
  });

  it('refuses any message on a tail connection', async () => {
    const state = await started();
    const client = await connect(state.port);

    await client.spawn(pipeRequest('s1', 'L1'));

    const raw = await Raw.ready(state.port);

    raw.send({ type: 'tail', session: 's1', launch: 'L1', after: null });
    await raw.until((m) => m.type === 'tailed');
    raw.send({ type: 'list', id: 1 });
    expect(await raw.until((m) => m.type === 'error')).toEqual({ type: 'error', message: 'A tailing client cannot send list.' });
  });
});

describe('pipe operations against a protocol-3 holder', () => {
  it('are refused as not sent, while every terminal operation still works', async () => {
    const state = await started({ protocol: 3 });
    const client = await connect(state.port);
    const notSent = (error: unknown) => error instanceof HolderError && error.notSent && error.message === t('session.host.noPipes.error');

    expect(client.compatible).toBe(true);
    expect(await client.spawn(pipeRequest('s1', 'L1')).catch(notSent)).toBe(true);
    expect(await client.writePipe('s1', 'L1', 'x').catch(notSent)).toBe(true);
    expect(await client.ack('s1', 'L1', 1).catch(notSent)).toBe(true);
    expect(await client.tail({ session: 's1', launch: 'L1', after: null, onLine: () => undefined }).catch(notSent)).toBe(true);
    expect(await PipeTailOpen(state.port).catch(notSent)).toBe(true);
    expect(state.pipes).toEqual([]);

    await client.spawn({ session: 't1', label: 'l', file: 'claude', args: [], cwd: 'D:/work', env: {}, cols: 80, rows: 24 });
    expect(await client.write('t1', 'typed')).toEqual({ rev: 1 });
    expect((await client.screen('t1')).text).toBeTypeOf('string');

    const attachment = await Attachment.open({ port: state.port, token: TOKEN, session: 't1', cols: 80, rows: 24, onData: () => undefined });

    clients.push(attachment);
  });
});

/** Opens a tail directly, as a client that skipped the protocol check would. */
async function PipeTailOpen(port: number): Promise<PipeTail> {
  const { PipeTail } = await import('../client.js');

  return PipeTail.open({ port, token: TOKEN, session: 's1', launch: 'L1', after: null, onLine: () => undefined });
}
