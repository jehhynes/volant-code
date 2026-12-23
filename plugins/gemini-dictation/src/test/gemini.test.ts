import { dictationRuns, LAST_WORDS_MS } from '@volant/dictation/runs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BAD_KEY, CATCH_UP, DOWN, gemini, LIMIT, NO_KEY, REFUSED, SETTLE_MS, TOO_LONG } from '../gemini.js';
import type { Socket } from '../gemini.js';
import plugin from '../server.js';

const KEY = 'SYNTHETIC-KEY/+';

/** A connection whose Google the test plays, with messages as recorded (docs/research/web-page.md, M208). */
class Google implements Socket {
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;
  binaryType: BinaryType = 'blob';
  onopen: Socket['onopen'] = null;
  onmessage: Socket['onmessage'] = null;
  onclose: Socket['onclose'] = null;
  onerror: Socket['onerror'] = null;

  constructor(readonly address: string) {}

  send(data: unknown): void {
    this.sent.push(JSON.parse(String(data)) as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
  }

  opens(): void {
    this.onopen!.call(this as never, new Event('open'));
    this.says({ setupComplete: {} });
  }

  says(message: unknown): void {
    const bytes = new TextEncoder().encode(JSON.stringify(message));

    this.onmessage!.call(this as never, { data: bytes.buffer } as MessageEvent);
  }

  starts = (): void => this.says({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_START', audioOffset: '0.520s' } });
  hears = (text: string): void => this.says({ serverContent: { interimInputTranscription: { text } } });
  finals = (text: string): void => this.says({ serverContent: { inputTranscription: { text } }, usageMetadata: { totalTokenCount: 85 } });
  ends = (seconds: number): void => this.says({ serverContent: {}, voiceActivity: { type: 'ACTIVITY_END', audioOffset: `${seconds}s` } });

  drops(code: number, reason = ''): void {
    this.onerror?.call(this as never, new Event('error'));
    this.onclose!.call(this as never, { code, reason } as CloseEvent);
  }
}

const start = (key: string | null = KEY, terms: string[] = []) => {
  const made: Google[] = [];
  const runs = dictationRuns(gemini({ key: () => key, terms, connect: (address) => (made.push(new Google(address)), made.at(-1)!) }));

  return { made, step: (seq: number, seconds = 0, end = false) => runs.step({ run: 'a', seq, audio: Buffer.alloc(seconds * 32_000).toString('base64'), end, language: 'en-US' }) };
};

describe("a dictation on Google's live transcription", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const opened = async (terms: string[] = []) => {
    const all = start(KEY, terms);
    const first = all.step(0);

    all.made[0]!.opens();
    expect(await first).toEqual({ closed: [], open: '', done: false });
    return { ...all, google: all.made[0]! };
  };
  const settled = async <T>(answer: Promise<T>): Promise<T | 'waiting'> => {
    await vi.advanceTimersByTimeAsync(0);
    return Promise.race([answer, Promise.resolve('waiting' as const)]);
  };

  it('sets up the model, the language and the terms, then sends the audio as it is', async () => {
    const { step, google } = await opened(['worktree', 'Vitest']);

    expect(google.address).toMatch(/^wss:\/\/generativelanguage\.googleapis\.com\/.*\?key=SYNTHETIC-KEY%2F%2B$/);
    expect(google.sent).toEqual([{ setup: { model: 'models/gemini-transcribe-live-1', generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: { languageCodes: ['en-US'], customVocabulary: ['worktree', 'Vitest'] } } }]);
    await step(1, 0.2);
    expect(google.sent[1]).toEqual({ realtimeInput: { audio: { data: Buffer.alloc(6_400).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
  });

  it('shows the words as they come and keeps each phrase, by its last words where Google gives no final text', async () => {
    const { step, google } = await opened();

    google.starts();
    google.hears('Ask Claude');
    google.hears('Ask Claude code');
    expect(await step(1, 2)).toEqual({ closed: [], open: 'Ask Claude code', done: false });
    google.finals('Ask Claude Code.');
    google.ends(1.8);
    google.starts();
    google.hears(' Then run');
    expect(await step(2, 2)).toEqual({ closed: ['Ask Claude Code.'], open: 'Then run', done: false });
    google.ends(3.5);
    expect(await step(3, 1)).toEqual({ closed: ['Ask Claude Code.', 'Then run'], open: '', done: false });
  });

  it('is done as the last phrase ends with the audio, and not at the end of one before it', async () => {
    const { step, google } = await opened();

    await step(1, 4);
    google.starts();
    google.hears('Fix the login.');

    const last = step(2, 0, true);

    await vi.advanceTimersByTimeAsync(0);
    expect(google.sent.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } });
    google.finals('Fix the login.');
    google.ends(2);
    // Another phrase was still on its way, with only words that could change.
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    google.starts();
    google.hears(' And the page');
    await vi.advanceTimersByTimeAsync(SETTLE_MS * 2);
    expect(await settled(last)).toBe('waiting');
    google.ends(3.9);
    expect(await settled(last)).toEqual({ closed: ['Fix the login.', 'And the page'], open: '', done: true });
    expect(google.closed).toBe(true);
  });

  it('waits a moment for more words where nobody speaks at the end', async () => {
    const { step, google } = await opened();

    await step(1, 4);
    google.starts();
    google.finals('Done.');
    google.ends(1);
    await vi.advanceTimersByTimeAsync(4_000);

    const last = step(2, 0, true);

    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(await settled(last)).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(last)).toMatchObject({ closed: ['Done.'], done: true });
  });

  it('waits for Google to get through audio that a slow connection held up', async () => {
    const { step, google } = await opened();
    const last = step(1, 9, true);

    await vi.advanceTimersByTimeAsync(9_000 / CATCH_UP + SETTLE_MS - 1);
    expect(await settled(last)).toBe('waiting');
    google.starts();
    google.finals('Said meanwhile.');
    google.ends(9);
    expect(await settled(last)).toMatchObject({ closed: ['Said meanwhile.'], done: true });
  });

  it('does not take words Google never finished for the last ones', async () => {
    const { step, google } = await opened();

    await step(1, 1);
    google.starts();
    google.hears('half a');

    const last = step(2, 0, true);

    await vi.advanceTimersByTimeAsync(LAST_WORDS_MS);
    expect(await last).toMatchObject({ open: 'half a', done: false, error: expect.stringContaining('last words may be missing') });
  });

  it.each([
    [1007, `API key not valid. Please pass a valid API key. ${KEY}`, BAD_KEY],
    [1011, `You exceeded your current quota: ${KEY}`, LIMIT],
    [1008, `Publisher model is not available to ${KEY}`, REFUSED],
    [1007, '', REFUSED],
    [1011, `Internal error ${KEY}`, 'Dictation stopped: Google ended the connection.'],
    [1006, '', 'Dictation stopped: Google ended the connection.'],
  ])('says why a connection closed with %i %j, keeping the words and nothing of the reason', async (code, reason, said) => {
    const { step, google } = await opened();

    google.starts();
    google.hears('kept');
    google.drops(code, reason);
    expect(await step(1, 0.2)).toEqual({ closed: [], open: 'kept', done: false, error: said });
  });

  it('says the 10 minutes are over when Google announced the end', async () => {
    const { step, google } = await opened();

    google.says({ goAway: { timeLeft: '10s' } });
    expect(await step(1, 0.2)).not.toHaveProperty('error');
    google.drops(1011, 'Session exceeded maximum duration');
    expect(await step(2, 0.2)).toMatchObject({ error: TOO_LONG });
  });

  it('lets another computer take the dictation where this one has no key or no way to Google, but not where the key is refused', async () => {
    const none = start(null);

    expect(await none.step(0)).toEqual({ error: NO_KEY, why: 'unset' });
    expect(none.made).toEqual([]);

    const offline = start();
    const first = offline.step(0);

    offline.made[0]!.drops(1006);
    expect(await first).toEqual({ error: DOWN, why: 'down' });

    const refused = start();
    const answer = refused.step(0);

    refused.made[0]!.onopen!.call(refused.made[0] as never, new Event('open'));
    refused.made[0]!.drops(1007, 'API key not valid. Please pass a valid API key.');
    expect(await answer).toEqual({ closed: [], open: '', done: false, error: BAD_KEY });
  });

  it('names no address in an error from making the connection', async () => {
    const runs = dictationRuns(
      gemini({
        key: () => KEY,
        terms: [],
        connect: (address) => {
          throw new Error(`Failed to connect to ${address}`);
        },
      }),
    );

    await expect(runs.step({ run: 'a', seq: 0, audio: '', end: false })).rejects.toThrow(new Error(DOWN));
  });
});

it('takes the terms trimmed, each once, and at most 1,000', () => {
  expect(plugin.parse!({ terms: [' Codex ', '', 'Codex', 'Vitest'] })).toEqual({ value: { terms: ['Codex', 'Vitest'] }, issues: [] });
  expect(plugin.parse!({ terms: Array.from({ length: 1_001 }, (_, i) => `term ${i}`) })).toEqual({ value: null, issues: [{ path: 'terms', text: 'must hold at most 1,000 names and terms.' }] });
  expect(plugin.parse!({})).toEqual({ value: { terms: [] }, issues: [] });
});
