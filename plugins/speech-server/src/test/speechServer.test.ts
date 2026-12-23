import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDLE_MS, LAST_WORDS_MS, LOST, NO_ADDRESS, OPEN_MS, speechRuns } from '../speechServer.js';
import type { Socket } from '../speechServer.js';

/** A connection whose server the test plays. */
class Server implements Socket {
  readonly sent: Array<string | number[]> = [];
  closed = false;
  onopen: Socket['onopen'] = null;
  onmessage: Socket['onmessage'] = null;
  onclose: Socket['onclose'] = null;
  onerror: Socket['onerror'] = null;

  send(data: unknown): void {
    this.sent.push(typeof data === 'string' ? data : [...new Float32Array(data as ArrayBuffer)]);
  }

  close(): void {
    this.closed = true;
  }

  accept(): void {
    this.onopen!.call(this as never, new Event('open'));
  }

  /** A message as sherpa-onnx's C++ server v2.0.4 sends it for its default endpointing, less the fields nothing reads. */
  says(text: string, segment: number, final = false, eof = false): void {
    this.message(JSON.stringify({ text, tokens: [], segment, start_time: 0, is_final: final, is_eof: eof }));
  }

  message(data: string): void {
    this.onmessage!.call(this as never, { data } as MessageEvent);
  }

  drop(): void {
    this.onclose!.call(this as never, {} as CloseEvent);
  }
}

const start = (url = 'ws://gpu:6006') => {
  const servers: Server[] = [];
  const log = vi.fn();
  const runs = speechRuns({ url, log, connect: () => (servers.push(new Server()), servers.at(-1)!) });

  return { runs, servers, log, step: (seq: number, audio = '', end = false, run = 'a') => runs.step({ run, seq, audio, end }) };
};
/** 16-bit samples as a step carries them. */
const pcm = (...samples: number[]): string => Buffer.from(Int16Array.from(samples).buffer).toString('base64');

describe('a dictation on the speech server', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A dictation whose server accepted it. */
  const opened = async () => {
    const all = start();
    const first = all.step(0);

    all.servers[0]!.accept();
    expect(await first).toEqual({ closed: [], open: '', done: false });
    return { ...all, server: all.servers[0]! };
  };

  it('sends the audio as float samples and gives each closed segment, the open one, and the last words after Done', async () => {
    const { step, server } = await opened();

    server.says('After early', 0);
    expect(await step(1, pcm(16_384, -32_768))).toEqual({ closed: [], open: 'After early', done: false });
    // A hypothesis that changes replaces the open words.
    server.says('After an early nightfall', 0);
    server.says('After an early nightfall.', 0, true);
    expect(await step(2)).toEqual({ closed: ['After an early nightfall.'], open: '', done: false });
    server.says('', 1);
    server.says('God as', 1);
    expect(await step(3)).toEqual({ closed: ['After an early nightfall.'], open: 'God as', done: false });

    const last = step(4, pcm(0), true);

    await vi.advanceTimersByTimeAsync(0);
    expect(server.sent).toEqual([[0.5, -1], [0], 'Done']);
    server.says('God as a', 1);
    server.says('God as a direct consequence', 1, true, true);
    server.message('Done!');
    expect(await last).toEqual({ closed: ['After an early nightfall.', 'God as a direct consequence'], open: '', done: true });
    expect(server.closed).toBe(true);
  });

  it('answers a step sent again as it did, the last one included, without sending its audio twice', async () => {
    const { step, server } = await opened();
    const answered = await step(1, pcm(1));

    server.says('later', 0);
    expect(await step(1, pcm(1))).toEqual(answered);
    expect(server.sent).toHaveLength(1);

    const ends = [step(2, '', true), step(2, '', true)];

    await vi.advanceTimersByTimeAsync(0);
    server.message('Done!');
    expect(await Promise.all(ends)).toEqual([{ closed: [], open: 'later', done: true }, { closed: [], open: 'later', done: true }]);
    // The answer that got lost is still there for a while after the connection closed.
    server.drop();
    expect(await step(2, '', true)).toMatchObject({ done: true });
    expect(server.sent.filter((one) => one === 'Done')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(await step(2, '', true)).toEqual({ error: LOST });
  });

  it('keeps the dictations of two pages apart, and refuses one it does not know or a step out of order, as after a restart', async () => {
    const { step, runs, servers } = await opened();
    const other = step(0, '', false, 'b');

    servers[1]!.accept();
    await other;
    servers[0]!.says('from a', 0);
    servers[1]!.says('from b', 0);
    expect([await step(1), await step(1, '', false, 'b')]).toMatchObject([{ open: 'from a' }, { open: 'from b' }]);
    expect(await step(3)).toEqual({ error: LOST });
    expect(await step(5, '', false, 'c')).toEqual({ error: LOST });
    expect(servers).toHaveLength(2);

    runs.cancel('a');
    expect([servers[0]!.closed, servers[1]!.closed]).toEqual([true, false]);
    expect(await step(2)).toEqual({ error: LOST });
    runs.stop();
    expect(servers[1]!.closed).toBe(true);
  });

  it('says why when no server answers, when it ends the connection, and when it gives no last words, keeping those heard', async () => {
    const refused = start();
    const first = refused.step(0);

    refused.servers[0]!.drop();
    expect(await first).toMatchObject({ error: 'Dictation stopped: no speech server answered at ws://gpu:6006.' });
    expect(refused.log).toHaveBeenCalledOnce();

    const silent = start();
    const waiting = silent.step(0);

    await vi.advanceTimersByTimeAsync(OPEN_MS);
    expect(await waiting).toMatchObject({ error: 'Dictation stopped: no speech server answered at ws://gpu:6006.' });

    const dropped = await opened();

    dropped.server.says('kept words', 0);
    dropped.server.drop();
    expect(await dropped.step(1, pcm(1))).toEqual({ closed: [], open: 'kept words', done: false, error: 'Dictation stopped: the speech server ended the connection.' });

    const late = await opened();
    const last = late.step(1, '', true);

    late.server.says('almost', 0);
    await vi.advanceTimersByTimeAsync(LAST_WORDS_MS);
    expect(await last).toMatchObject({ open: 'almost', done: false, error: expect.stringContaining('last words may be missing') });
  });

  it("does not take a connection lost after the audio's end for the last words", async () => {
    const { step, server } = await opened();
    const last = step(1, '', true);

    await vi.advanceTimersByTimeAsync(0);
    server.says('do', 0);
    server.message('not JSON');
    server.drop();
    expect(await last).toEqual({ closed: [], open: 'do', done: false, error: 'Dictation stopped: the speech server ended the connection. The last words may be missing.' });
  });

  it('asks for an address where none is set', async () => {
    const { step, servers } = start('');

    expect(await step(0)).toMatchObject({ error: NO_ADDRESS });
    expect(servers).toHaveLength(0);
  });
});
