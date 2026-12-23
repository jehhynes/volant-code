import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dictationRuns, IDLE_MS, LAST_WORDS_MS, LOST, OPEN_MS } from '@volant/dictation/runs';
import { NO_ADDRESS, PHRASE_MESSAGES, PHRASE_MS, speechServer, STALLED_MS } from '../speechServer.js';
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

  /** A message as sherpa-onnx's C++ server v2.0.4 sends it for each piece of audio, less the fields nothing reads. */
  says(text: string, segment = 0): void {
    this.message(JSON.stringify({ text, tokens: [], segment, start_time: 0, is_final: false, is_eof: false }));
  }

  /** Says the same words through a pause that settles them. */
  pauses(text: string, segment = 0): void {
    vi.advanceTimersByTime(PHRASE_MS);
    for (let i = 0; i < PHRASE_MESSAGES; i++) this.says(text, segment);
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
  const runs = dictationRuns(speechServer({ url, connect: () => (servers.push(new Server()), servers.at(-1)!) }));

  return { runs, servers, step: (seq: number, audio = '', end = false, run = 'a') => runs.step({ run, seq, audio, end }) };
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

  it('sends the audio as float samples and gives the words heard, and the last ones after Done', async () => {
    const { step, server } = await opened();

    server.says('After early');
    expect(await step(1, pcm(16_384, -32_768))).toEqual({ closed: [], open: 'After early', done: false });
    // A hypothesis that changes replaces the open words.
    server.says('After an early');
    expect(await step(2)).toEqual({ closed: [], open: 'After an early', done: false });

    const last = step(3, pcm(0), true);

    await vi.advanceTimersByTimeAsync(0);
    expect(server.sent).toEqual([[0.5, -1], [0], 'Done']);
    server.says('After an early nightfall');
    server.message('Done!');
    expect(await last).toEqual({ closed: ['After an early nightfall'], open: '', done: true });
    expect(server.closed).toBe(true);
  });

  it('settles the words a pause follows into a phrase that no longer changes, with one segment for the whole dictation or one for each pause', async () => {
    const { step, server } = await opened();

    server.says('open the');
    server.pauses('open the logs');
    // The pause counts from the last change, and one late message after a stall settles nothing, as a word may be half heard.
    expect(await step(1)).toEqual({ closed: [], open: 'open the logs', done: false });
    server.pauses('open the logs');
    expect(await step(2)).toEqual({ closed: ['open the logs'], open: '', done: false });
    // The model adds a full stop to words already settled.
    server.says('open the logs. Then restart');
    expect(await step(3)).toEqual({ closed: ['open the logs'], open: 'Then restart', done: false });
    server.pauses('open the logs. Then restart');
    server.says('', 1);
    server.says('and check', 1);
    expect(await step(4)).toEqual({ closed: ['open the logs', 'Then restart'], open: 'and check', done: false });
  });

  it('fails a server that says nothing while it gets audio, as after its computer went to sleep', async () => {
    const { step, server } = await opened();

    await step(1, pcm(1));
    server.says('');
    vi.advanceTimersByTime(STALLED_MS * 2);
    // Nothing was sent meanwhile, as while a phone's audio was interrupted.
    expect(await step(2, pcm(1))).not.toHaveProperty('error');
    vi.advanceTimersByTime(STALLED_MS + 1);
    expect(await step(3, pcm(1))).toMatchObject({ error: 'Dictation stopped: the speech server stopped answering.' });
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
    expect(await Promise.all(ends)).toEqual([{ closed: ['later'], open: '', done: true }, { closed: ['later'], open: '', done: true }]);
    // The answer that got lost is still there for a while after the connection closed.
    server.drop();
    expect(await step(2, '', true)).toMatchObject({ done: true });
    expect(server.sent.filter((one) => one === 'Done')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(await step(2, '', true)).toEqual({ error: LOST, why: 'lost' });
  });

  it('keeps the dictations of two pages apart, and refuses one it does not know or a step out of order, as after a restart', async () => {
    const { step, runs, servers } = await opened();
    const other = step(0, '', false, 'b');

    servers[1]!.accept();
    await other;
    servers[0]!.says('from a', 0);
    servers[1]!.says('from b', 0);
    expect([await step(1), await step(1, '', false, 'b')]).toMatchObject([{ open: 'from a' }, { open: 'from b' }]);
    expect(await step(3)).toEqual({ error: LOST, why: 'lost' });
    expect(await step(5, '', false, 'c')).toEqual({ error: LOST, why: 'lost' });
    expect(servers).toHaveLength(2);

    runs.cancel('a');
    expect([servers[0]!.closed, servers[1]!.closed]).toEqual([true, false]);
    expect(await step(2)).toEqual({ error: LOST, why: 'lost' });
    runs.stop();
    expect(servers[1]!.closed).toBe(true);
  });

  it('says why when no server answers, when it ends the connection, and when it gives no last words, keeping those heard', async () => {
    const refused = start();
    const first = refused.step(0);

    refused.servers[0]!.drop();
    expect(await first).toEqual({ error: 'Dictation stopped: no speech server answered at ws://gpu:6006.', why: 'down' });
    // The step sent again, as once other computers were asked, is told the same.
    expect(await refused.step(0)).toMatchObject({ why: 'down' });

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

    expect(await step(0)).toEqual({ error: NO_ADDRESS, why: 'unset' });
    expect(servers).toHaveLength(0);
  });
});
