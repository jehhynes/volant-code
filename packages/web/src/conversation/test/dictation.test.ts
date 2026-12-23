import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAKE_PAUSED, FakeDictation, fakeDictation } from '../../test/fakeDictation.js';
import type { DictationProvider } from '../../plugins/dictationProvider.js';
import { Dictation, MicGroup, STUCK_STOP, TRACE_CHARS } from '../dictation.js';
import type { DictationEnd } from '../dictation.js';
import type { MicState } from '../voiceControls.js';

/** A dictation on `provider`, holding the mic's state as the composer's slice does, on a clock the test moves. */
const start = (provider: DictationProvider | null = fakeDictation) => {
  let mic: MicState = 'off';
  const clock = { at: 1_000_000 };
  const deps = {
    provider: () => provider,
    lang: () => 'en-GB',
    interim: vi.fn<(text: string) => void>(),
    final: vi.fn<(text: string) => void>(),
    state: () => mic,
    set: vi.fn((next: MicState) => void (mic = next)),
    failed: vi.fn<(error: string) => void>(),
    notice: vi.fn<(message: string) => void>(),
    problem: vi.fn<(problem: string, trace: string) => void>(),
    ended: vi.fn<(end: DictationEnd) => void>(),
    now: () => clock.at,
  };

  return { ...deps, dictation: new Dictation(deps), clock, words: () => deps.final.mock.calls.map(([text]) => text) };
};

FakeDictation.on = true;
afterEach(() => void (FakeDictation.made = []));

describe('a mic on any provider', () => {
  it('is starting until the provider listens, gives its words, and is off from the stop while the last ones come', () => {
    const { dictation, state, interim, words, ended, clock } = start();

    dictation.start();
    const run = FakeDictation.last!;

    expect([state(), run.options.language, dictation.running]).toEqual(['starting', 'en-GB', true]);
    run.listen();
    expect(state()).toBe('listening');
    clock.at += 700;
    run.hear(['fix the', true], ['login', false]);
    expect(interim).toHaveBeenLastCalledWith('login');
    clock.at += 300;
    dictation.stop();
    expect([state(), run.stopped, dictation.running]).toEqual(['off', true, true]);
    run.listen();
    run.hear(['fix the', true], ['login page', true]);
    expect(state()).toBe('off');
    run.end();
    expect(words()).toEqual(['fix the', 'login page']);
    expect(dictation.running).toBe(false);
    expect(ended).toHaveBeenCalledExactlyOnceWith({ reason: 'stopped', cause: 'stop', ms: 1_000, sinceResultMs: 0, finals: 2, detail: '', notable: false, trace: '' });
  });

  it('shows listening at the first words of a provider that never said it listens', () => {
    const { dictation, state } = start();

    dictation.start();
    FakeDictation.last!.hear(['hello', false]);
    expect(state()).toBe('listening');
  });

  it('keeps the words that may still change when dictation pauses, fails or is finished, and drops them on an abort', () => {
    for (const [end, kept, said, reason, cause] of [
      [(_: Dictation, run: FakeDictation) => run.end(), ['login'], FAKE_PAUSED, 'paused', 'pause'],
      [(_: Dictation, run: FakeDictation) => run.fail('network'), ['login'], 'Dictation stopped: the speech service was lost.', 'failed', 'error:network'],
      [(dictation: Dictation) => dictation.finish('hidden', 'The page was hidden.'), ['login'], 'The page was hidden.', 'stopped', 'hidden'],
      [(dictation: Dictation) => dictation.finish('list'), ['login'], null, 'stopped', 'list'],
      [(dictation: Dictation) => dictation.abort('cancel'), [], null, 'stopped', 'cancel'],
    ] as const) {
      const { dictation, state, interim, words, failed, ended } = start();

      dictation.start();
      FakeDictation.last!.hear(['login', false]);
      end(dictation, FakeDictation.last!);
      expect(words(), cause).toEqual(kept);
      expect(interim).toHaveBeenLastCalledWith('');
      expect([state(), dictation.running]).toEqual(['off', false]);
      expect(failed.mock.calls).toEqual(said === null ? [] : [[said]]);
      expect(ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason, cause, notable: said !== null }));
    }
  });

  it('ends the run the page finishes and ignores what it says after; a start while one gives its last words finishes that one', () => {
    const { dictation, words, failed, state, ended } = start();

    dictation.start();
    const first = FakeDictation.last!;

    first.hear(['almost', false]);
    dictation.stop();
    dictation.start();
    expect(first.aborted).toBe(true);
    first.hear(['late', true]);
    first.fail('network');
    first.events.notice('Late.');
    expect(words()).toEqual(['almost']);
    expect(failed).not.toHaveBeenCalled();
    expect(state()).toBe('starting');
    expect(ended).toHaveBeenCalledOnce();
    expect(FakeDictation.made).toHaveLength(2);
  });

  it('ends a run its own start or a listener ended while it started', () => {
    const one = start();

    // As the page does when the session can no longer take a message.
    one.set.mockImplementationOnce(() => {
      one.dictation.abort('no-messages');
      return undefined;
    });
    one.dictation.start();
    expect([one.dictation.running, FakeDictation.last!.aborted]).toEqual([false, true]);

    // A provider that ends within its start, as one whose microphone is refused at once.
    const two = start({ available: () => true, start: (options, events) => (events.ended({ reason: 'failed', cause: 'error:not-allowed', error: 'No microphone.' }), new FakeDictation(options, events)) });

    two.dictation.start();
    expect(two.failed).toHaveBeenCalledExactlyOnceWith('No microphone.');
    expect([two.state(), two.dictation.running, FakeDictation.last!.aborted]).toEqual(['off', false, true]);
  });

  it('says why when the provider throws at the start, and keeps the words when it throws at the stop', () => {
    const throwing = start({
      available: () => true,
      start: () => {
        throw new Error('no audio');
      },
    });

    throwing.dictation.start();
    expect(throwing.failed).toHaveBeenCalledExactlyOnceWith('Dictation did not start: no audio');
    expect(throwing.ended).toHaveBeenCalledWith(expect.objectContaining({ reason: 'failed', cause: 'start-failed' }));
    expect(throwing.state()).toBe('off');

    const { dictation, words, ended } = start();

    dictation.start();
    FakeDictation.last!.hear(['hello', false]);
    FakeDictation.last!.stop = () => {
      throw new Error('stop failed');
    };
    dictation.stop();
    expect(words()).toEqual(['hello']);
    expect(ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause: 'stop-failed', notable: true }));
  });

  it('waits for the last words of a provider whose words trail the speech: true once it gave them, false for any other end', async () => {
    for (const [end, complete] of [
      [(_: Dictation, run: FakeDictation) => (run.hear(['page', true]), run.end()), true],
      [(_: Dictation, run: FakeDictation) => run.fail('network'), false],
      [(dictation: Dictation) => dictation.finish('work-item'), false],
      [(dictation: Dictation) => dictation.start(), false],
      [(dictation: Dictation) => dictation.abort('cancel'), false],
    ] as const) {
      const { dictation, state } = start({ ...fakeDictation, trails: true });

      dictation.start();
      const run = FakeDictation.last!;
      const words = dictation.settle();

      expect([run.stopped, state()]).toEqual([true, 'off']);
      // Stopped already, it waits for the same end.
      const again = dictation.settle();

      end(dictation, run);
      expect(await Promise.all([words, again])).toEqual([complete, complete]);
    }

    const { dictation } = start();

    expect(dictation.settle()).toBeNull();
    dictation.start();
    expect(dictation.settle()).toBeNull();
    expect(FakeDictation.last!.stopped).toBe(false);
  });

  it('starts nothing with no provider, or one that cannot dictate here', () => {
    const none = start(null);
    const cannot = start({ ...fakeDictation, available: () => false });

    for (const { dictation, state } of [none, cannot]) {
      dictation.start();
      expect([dictation.supported, dictation.running, state()]).toEqual([false, false, 'off']);
    }

    expect(FakeDictation.made).toHaveLength(0);
  });

  it('ends a mic shown on with nothing running at the next tap, saying so in the log, and starts on the one after', () => {
    const { dictation, set, state, problem, ended, failed } = start();

    // The mic's state left on, as by an owner, with nothing running: no tap could turn it off.
    set('listening');
    dictation.stop();
    expect(state()).toBe('off');
    expect(failed).toHaveBeenCalledWith(STUCK_STOP);
    expect(problem).toHaveBeenCalledExactlyOnceWith('stuck', expect.stringContaining('stuck'));
    expect(ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'failed', cause: 'stuck' }));

    set('starting');
    dictation.start();
    expect(FakeDictation.made).toHaveLength(1);
    expect(dictation.running).toBe(true);
  });

  it("says a provider's notice while dictation goes on, with the trace for the log, and adds its detail to the end", () => {
    const { dictation, notice, problem, ended } = start({ available: () => true, start: (options, events) => Object.assign(new FakeDictation(options, events), { detail: () => 'held=reused' }) });

    dictation.start();
    FakeDictation.last!.events.note('no-result');
    FakeDictation.last!.events.notice('No words heard yet.');
    expect(notice).toHaveBeenCalledExactlyOnceWith('No words heard yet.');
    expect(problem).toHaveBeenCalledExactlyOnceWith('notice', expect.stringMatching(/ no-result$/));
    expect(ended).not.toHaveBeenCalled();
    dictation.stop();
    FakeDictation.last!.end();
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ detail: 'held=reused' }));
  });
});

describe("a dictation's trace", () => {
  it('goes with an end to diagnose: words said twice, or one the provider asked for, never with the words', () => {
    const { dictation, ended, words } = start();
    const last = () => ended.mock.lastCall![0];

    dictation.start();
    FakeDictation.last!.hear(['please call the office', true], ['please call the office', true]);
    dictation.stop();
    FakeDictation.last!.end();
    expect(words()).toEqual(['please call the office', 'please call the office']);
    expect(last()).toMatchObject({ notable: true, trace: expect.stringContaining('dup:final len=22') });
    expect(last().trace).not.toMatch(/please|office/);

    dictation.start();
    FakeDictation.last!.hear(['please call the office', true], ['please call the office', false]);
    dictation.finish('send');
    expect(last()).toMatchObject({ notable: true, trace: expect.stringContaining('dup:live len=22') });

    // A short word said again is speech, not a duplicate.
    dictation.start();
    FakeDictation.last!.hear(['go', true], ['go home', true]);
    dictation.finish('send');
    expect(last()).toMatchObject({ notable: false, trace: '' });

    dictation.start();
    FakeDictation.last!.events.note('stop-wait', true);
    dictation.finish('send');
    expect(last()).toMatchObject({ notable: true, trace: expect.stringContaining('stop-wait') });
  });

  it(`keeps the newest events that fit ${TRACE_CHARS} characters`, () => {
    const { dictation } = start();

    dictation.start();
    for (let i = 0; i < 200; i++) dictation.note(`an event with a long enough name ${i}`);
    expect(dictation.trace().length).toBeLessThanOrEqual(TRACE_CHARS);
    expect(dictation.trace()).toMatch(/^….*name 199$/);
  });
});

describe('the mics of a page', () => {
  it('listen one at a time: a mic that claims it finishes the others, and a claim for none finishes all', () => {
    const group = new MicGroup();
    const ends: string[] = [];
    const first = (): void => void ends.push('first');
    const second = (): void => void ends.push('second');
    const leave = group.join(first);

    group.join(second);
    group.claim(first);
    expect(ends).toEqual(['second']);
    group.claim(null);
    expect(ends).toEqual(['second', 'first', 'second']);
    leave();
    group.claim(null);
    expect(ends).toEqual(['second', 'first', 'second', 'second']);
  });
});
