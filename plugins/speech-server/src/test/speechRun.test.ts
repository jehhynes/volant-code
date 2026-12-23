import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureEvents } from '../capture.js';
import type { Heard, Step } from '../protocol.js';
import { GIVE_UP_MS, NO_ANSWER, NO_LAST_WORDS, RESEND_MS, SpeechRun, STEP_SAMPLES } from '../speechRun.js';

const NOTHING: Heard = { closed: [], open: '', done: false };

/** A dictation whose microphone and server module the test plays; each step waits for the test's answer. */
const start = () => {
  const steps: Array<Step & { answer(heard: Partial<Heard>): Promise<void>; restart(): Promise<void>; lose(): Promise<void> }> = [];
  const cancelled: string[] = [];
  const released = vi.fn();
  let microphone!: CaptureEvents;
  const settle = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0));
  const events = { listening: vi.fn(), interim: vi.fn(), final: vi.fn(), notice: vi.fn(), note: vi.fn(), ended: vi.fn() };
  const run = new SpeechRun(
    {
      run: 'r1',
      now: () => Date.now(),
      cancel: (id) => void cancelled.push(id),
      capture: (given) => ((microphone = given), { stop: released }),
      step: (step) =>
        new Promise((resolve, reject) =>
          steps.push({
            ...step,
            answer: (heard) => (resolve({ ...NOTHING, ...heard }), settle()),
            restart: () => (resolve({ error: 'Restarted.' }), settle()),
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

describe('a dictation through the speech server', () => {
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
    await steps[2]!.answer({ closed: ['Fix the login.', '', 'and the page.'], done: true });
    expect(events.final.mock.calls).toEqual([['Fix the login.'], ['and the page.']]);
    expect(events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'stopped', cause: 'stop' });
    expect(cancelled).toEqual([]);
    expect(run.detail()).toMatch(/^steps=3 resent=0 slowest=\d+ms lastWords=\d+ms$/);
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
    expect(events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'stopped', cause: 'stop' });
  });

  it('fails, saying why, when no answer comes in time, the last words do not, the server has an error or the microphone stops', async () => {
    const silent = start();

    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect(silent.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', cause: 'error:no-answer', error: NO_ANSWER });
    expect(silent.released).toHaveBeenCalled();

    const late = start();

    await vi.advanceTimersByTimeAsync(4_000);
    late.run.stop();
    await late.steps[0]!.answer({});
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect(late.events.ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'failed', error: NO_LAST_WORDS }));

    const refused = start();

    await refused.steps[0]!.answer({ closed: ['kept'], open: 'words', error: 'No speech server.' });
    expect([refused.events.final.mock.calls, refused.events.interim.mock.calls]).toEqual([[['kept']], [['words']]]);
    expect(refused.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', cause: 'error:speech-server', error: 'No speech server.' });

    // A server that restarted knows none of the words, which stay shown.
    const restarted = start();

    await restarted.steps[0]!.answer({ open: 'keep these words' });
    for (const value of [1, 2]) restarted.speak(value);
    await restarted.steps[1]!.restart();
    expect(restarted.events.interim.mock.calls).toEqual([['keep these words']]);
    expect(restarted.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', cause: 'error:speech-server', error: 'Restarted.' });

    const taken = start();

    taken.microphone.failed('error:microphone-ended', 'The microphone stopped.');
    expect(taken.events.ended).toHaveBeenCalledExactlyOnceWith({ reason: 'failed', cause: 'error:microphone-ended', error: 'The microphone stopped.' });
    expect(taken.cancelled).toEqual(['r1']);
  });

  it('lets go of the microphone and the connection on a cancel, and says nothing after', async () => {
    const { run, steps, events, released, cancelled } = start();

    run.cancel();
    expect([released.mock.calls.length > 0, cancelled]).toEqual([true, ['r1']]);
    await steps[0]!.answer({ closed: ['late'], done: true });
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect([events.final, events.interim, events.ended].map((one) => one.mock.calls.length)).toEqual([0, 0, 0]);
    expect(steps).toHaveLength(1);
  });
});
