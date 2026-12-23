import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureEvents } from '../capture.js';
import type { Heard, Step } from '../protocol.js';
import { CUT, GIVE_UP_MS, LAST_WORDS_MS, NO_ANSWER, noLastWords, QUIET, QUIET_MS, RESEND_MS, SILENT, SILENT_SAMPLES, SpeechRun, STEP_MAX_SAMPLES, STEP_SAMPLES, TRY_MS } from '../speechRun.js';

const NOTHING: Heard = { closed: [], open: '', done: false };

/** A dictation whose microphone and server module the test plays; each step waits for the test's answer. */
const start = () => {
  const steps: Array<Step & { answer(heard: Partial<Heard>): Promise<void>; refuse(why: 'unset' | 'lost'): Promise<void>; lose(): Promise<void> }> = [];
  const cancelled: Array<[id: string, why?: string]> = [];
  let ids = 0;
  const released = vi.fn();
  let microphone!: CaptureEvents;
  const settle = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0));
  const events = { listening: vi.fn(), interim: vi.fn(), final: vi.fn(), notice: vi.fn(), ended: vi.fn() };
  const run = new SpeechRun(
    {
      name: 'the speech server',
      language: 'en-US',
      newId: () => `r${++ids}`,
      now: () => Date.now(),
      cancel: (id, why) => void cancelled.push(why === undefined ? [id] : [id, why]),
      capture: (given) => ((microphone = given), { stop: released }),
      step: (step) =>
        new Promise((resolve, reject) =>
          steps.push({
            ...step,
            answer: (heard) => (resolve({ ...NOTHING, ...heard }), settle()),
            refuse: (why: 'unset' | 'lost') => (resolve({ error: `Refused: ${why}.`, why }), settle()),
            lose: () => (reject(new Error('The server did not answer.')), settle()),
          }),
        ),
    },
    events,
  );
  /** 100 ms of samples of one value. */
  const speak = (value: number): void => microphone.frame(new Int16Array(STEP_SAMPLES / 2).fill(value));

  run.start();
  return { run, events, steps, cancelled, released, speak, microphone, settle };
};
/** The distinct samples a step carries, in order. */
const said = (step: Step): number[] => {
  const bytes = Uint8Array.from(atob(step.audio), (one) => one.charCodeAt(0));

  return [...new Int16Array(bytes.buffer)].filter((value, i, all) => value !== all[i - 1]);
};

describe('a dictation through a server module', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('opens the connection at the press, keeps what is said meanwhile, and sends one step at a time with all the audio since the last', async () => {
    const { steps, events, speak, microphone } = start();

    expect(steps.map(({ run, seq, audio, end }) => [run, seq, audio, end])).toEqual([['r1', 0, '', false]]);
    microphone.started();
    expect(events.listening).toHaveBeenCalledOnce();
    for (const value of [1, 2, 3]) speak(value);
    expect(steps).toHaveLength(1);
    await steps[0]!.answer({});
    expect([steps[1]!.seq, said(steps[1]!)]).toEqual([1, [1, 2, 3]]);
    // Not before there is enough audio.
    await steps[1]!.answer({});
    speak(4);
    expect(steps).toHaveLength(2);
    speak(5);
    expect([steps[2]!.seq, said(steps[2]!)]).toEqual([2, [4, 5]]);
  });

  it('gives each closed segment once and the open one in place of the last, then the last words after a stop', async () => {
    const { run, steps, events, speak, released, cancelled } = start();

    await steps[0]!.answer({ open: 'fix the' });
    for (const value of [1, 2]) speak(value);
    await steps[1]!.answer({ closed: ['Fix the login.'], open: 'and' });
    expect(events.final.mock.calls).toEqual([['Fix the login.']]);
    expect(events.interim.mock.calls).toEqual([['fix the'], ['and']]);

    speak(3);
    run.stop();
    expect(released).toHaveBeenCalled();
    expect([said(steps[2]!), steps[2]!.end]).toEqual([[3], true]);
    await steps[2]!.answer({ closed: ['Fix the login.', 'and the page.'], done: true });
    expect(events.final.mock.calls).toEqual([['Fix the login.'], ['and the page.']]);
    expect(events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'stopped' });
    expect(cancelled).toEqual([]);
  });

  it('sends a step that got no answer again as it was, and the audio said meanwhile after it', async () => {
    const { run, steps, speak, events } = start();

    await steps[0]!.answer({});
    for (const value of [1, 2]) speak(value);
    await steps[1]!.lose();
    for (const value of [3, 4]) speak(value);
    await vi.advanceTimersByTimeAsync(RESEND_MS);
    expect([steps[2]!.seq, steps[2]!.audio]).toEqual([1, steps[1]!.audio]);
    run.stop();
    expect(steps).toHaveLength(3);
    await steps[2]!.answer({});
    expect([steps[3]!.seq, said(steps[3]!), steps[3]!.end]).toEqual([2, [3, 4], true]);
    await steps[3]!.lose();
    await vi.advanceTimersByTimeAsync(RESEND_MS);
    await steps[4]!.answer({ closed: ['all of it'], done: true });
    expect(events.final.mock.calls).toEqual([['all of it']]);
    expect(events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'stopped' });
  });

  it('waits out a connection that is down, or hangs, with the microphone on, then sends what was said meanwhile in steps that fit a request', async () => {
    const { run, steps, speak, events } = start();

    // No answer at all: the try is given up and the step sent again.
    await vi.advanceTimersByTimeAsync(TRY_MS + RESEND_MS);
    expect(steps.map((one) => one.seq)).toEqual([0, 0]);
    for (let i = 0; i < (STEP_MAX_SAMPLES * 2.5) / (STEP_SAMPLES / 2); i++) speak(i);
    await vi.advanceTimersByTimeAsync(20_000);
    run.stop();
    await steps.at(-1)!.answer({});

    const sent = steps.filter((one) => one.seq > 0);

    await sent[0]!.answer({});
    await steps.at(-1)!.answer({});
    const parts = steps.filter((one) => one.seq > 0);

    expect(parts.map((one) => [one.seq, atob(one.audio).length / 2, one.end])).toEqual([
      [1, STEP_MAX_SAMPLES, false],
      [2, STEP_MAX_SAMPLES, false],
      [3, STEP_MAX_SAMPLES / 2, true],
    ]);
    await parts[2]!.answer({ closed: ['all of it'], done: true });
    expect(events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'stopped' });
  });

  it('goes on in a new run where the server module lost this one, as when Volant Code restarted, keeping the words and sending the same audio, and says at the end that a word may be missing', async () => {
    const { run, steps, events, speak, cancelled } = start();

    await steps[0]!.answer({ closed: ['Fix the login.'], open: 'and the' });
    for (const value of [1, 2]) speak(value);
    await steps[1]!.refuse('lost');
    expect(events.final.mock.calls).toEqual([['Fix the login.'], ['and the']]);
    expect(events.interim).toHaveBeenLastCalledWith('');
    expect([steps[2]!.run, steps[2]!.seq, said(steps[2]!)]).toEqual(['r2', 0, [1, 2]]);
    await steps[2]!.answer({ closed: ['page'] });
    run.stop();
    expect([steps[3]!.run, steps[3]!.seq, steps[3]!.end]).toEqual(['r2', 1, true]);
    await steps[3]!.answer({ closed: ['page'], done: true });
    expect(events.final.mock.calls.flat()).toEqual(['Fix the login.', 'and the', 'page']);
    // Failed, so a Send or a hold's release that waited for the last words sends nothing.
    expect(events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', error: CUT });
    expect(cancelled).toEqual([['r2', expect.stringContaining('restarted=1')]]);
  });

  it('fails, saying why in the server log too, when no answer comes in time, the last words do not, the server has an error or the microphone stops', async () => {
    const silent = start();

    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect(silent.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', error: NO_ANSWER });
    expect(silent.released).toHaveBeenCalled();

    const late = start();

    await vi.advanceTimersByTimeAsync(4_000);
    late.run.stop();
    await late.steps[0]!.answer({});
    await vi.advanceTimersByTimeAsync(LAST_WORDS_MS);
    expect(late.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', error: noLastWords('the speech server') });

    const refused = start();

    await refused.steps[0]!.answer({ closed: ['kept'], open: 'words', error: 'No speech server.' });
    expect([refused.events.final.mock.calls, refused.events.interim.mock.calls]).toEqual([[['kept']], [['words']]]);
    expect(refused.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', error: 'No speech server.' });
    expect(refused.cancelled).toEqual([['r1', expect.stringMatching(/^Dictation ended: error:recognizer: No speech server\. steps=1 resent=0 restarted=0 interrupted=0 slowest=\d+ms$/)]]);
    expect(refused.cancelled[0]![1]).not.toMatch(/kept|words/);

    const unset = start();

    await unset.steps[0]!.refuse('unset');
    expect(unset.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', error: 'Refused: unset.' });

    const taken = start();

    taken.microphone.failed('error:microphone-ended', 'The microphone stopped.');
    expect(taken.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', error: 'The microphone stopped.' });
  });

  it('turns a microphone nobody talks to off after a while, counted from the last words', async () => {
    const { steps, events, speak, released } = start();

    await steps[0]!.answer({});
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1_000);
    for (const value of [1, 2]) speak(value);
    await steps[1]!.answer({ open: 'still here' });
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(events.ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'paused', error: QUIET });
    expect(released).toHaveBeenCalled();
  });

  it('says once that a microphone gives only silence from the start, and goes on', async () => {
    const { events, speak, steps } = start();
    const frames = SILENT_SAMPLES / (STEP_SAMPLES / 2);

    for (let i = 0; i < frames - 1; i++) speak(0);
    expect(events.notice).not.toHaveBeenCalled();
    for (let i = 0; i < frames * 2; i++) speak(0);
    expect(events.notice).toHaveBeenCalledExactlyOnceWith(SILENT);
    expect(events.ended).not.toHaveBeenCalled();
    expect(steps[0]!.language).toBe('en-US');

    const heard = start();

    heard.speak(1);
    for (let i = 0; i < frames * 2; i++) heard.speak(0);
    expect(heard.events.notice).not.toHaveBeenCalled();
  });

  it('lets go of the microphone and the connection on a cancel, and says nothing after', async () => {
    const { run, steps, events, released, cancelled } = start();

    run.cancel();
    expect([released.mock.calls.length > 0, cancelled]).toEqual([true, [['r1']]]);
    await steps[0]!.answer({ closed: ['late'], done: true });
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect([events.final, events.interim, events.ended].map((one) => one.mock.calls.length)).toEqual([0, 0, 0]);
    expect(steps).toHaveLength(1);
  });
});
