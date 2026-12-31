import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAKE_PAUSED, FakeDictation, fakeDictation } from '../../test/fakeDictation.js';
import type { DictationProvider } from '../../plugins/dictationProvider.js';
import { Dictation, MicGroup } from '../dictation.js';
import type { MicState } from '../voiceControls.js';

/** A dictation on `provider`, holding the mic's state as the composer's slice does. */
const start = (provider: DictationProvider | null = fakeDictation) => {
  let mic: MicState = 'off';
  const deps = {
    provider: () => provider,
    lang: () => 'en-GB',
    interim: vi.fn<(text: string) => void>(),
    final: vi.fn<(text: string) => void>(),
    state: () => mic,
    set: vi.fn((next: MicState) => void (mic = next)),
    failed: vi.fn<(error: string) => void>(),
    notice: vi.fn<(message: string) => void>(),
    ended: vi.fn<(reason: string) => void>(),
  };

  return { ...deps, dictation: new Dictation(deps), words: () => deps.final.mock.calls.map(([text]) => text) };
};

FakeDictation.on = true;
afterEach(() => void (FakeDictation.made = []));

describe('a mic on any provider', () => {
  it('is starting until the provider listens, gives its words, and is off from the stop while the last ones come', () => {
    const { dictation, state, interim, words, ended } = start();

    dictation.start();
    const run = FakeDictation.last!;

    expect([state(), run.options.language, dictation.running]).toEqual(['starting', 'en-GB', true]);
    run.listen();
    expect(state()).toBe('listening');
    run.hear(['fix the', true], ['login', false]);
    expect(interim).toHaveBeenLastCalledWith('login');
    dictation.stop();
    expect([state(), run.stopped, dictation.running]).toEqual(['off', true, true]);
    run.listen();
    run.hear(['fix the', true], ['login page', true]);
    expect(state()).toBe('off');
    run.end();
    expect(words()).toEqual(['fix the', 'login page']);
    expect(dictation.running).toBe(false);
    expect(ended).toHaveBeenCalledExactlyOnceWith('stopped');
  });

  it('shows listening at the first words of a provider that never said it listens', () => {
    const { dictation, state } = start();

    dictation.start();
    FakeDictation.last!.hear(['hello', false]);
    expect(state()).toBe('listening');
  });

  it('keeps the words that may still change when dictation pauses, fails or is finished, and drops them on an abort', () => {
    for (const [end, kept, said, reason] of [
      [(_: Dictation, run: FakeDictation) => run.end(), ['login'], FAKE_PAUSED, 'paused'],
      [(_: Dictation, run: FakeDictation) => run.fail('network'), ['login'], 'Dictation stopped: the speech service was lost.', 'failed'],
      [(dictation: Dictation) => dictation.finish('The page was hidden.'), ['login'], 'The page was hidden.', 'stopped'],
      [(dictation: Dictation) => dictation.finish(), ['login'], null, 'stopped'],
      [(dictation: Dictation) => dictation.abort(), [], null, 'stopped'],
    ] as const) {
      const { dictation, state, interim, words, failed, ended } = start();

      dictation.start();
      FakeDictation.last!.hear(['login', false]);
      end(dictation, FakeDictation.last!);
      expect(words()).toEqual(kept);
      expect(interim).toHaveBeenLastCalledWith('');
      expect([state(), dictation.running]).toEqual(['off', false]);
      expect(failed.mock.calls).toEqual(said === null ? [] : [[said]]);
      expect(ended).toHaveBeenCalledExactlyOnceWith(reason);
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
      one.dictation.abort();
      return undefined;
    });
    one.dictation.start();
    expect([one.dictation.running, FakeDictation.last!.aborted]).toEqual([false, true]);

    // A provider that ends within its start, as one whose microphone is refused at once.
    const two = start({ available: () => true, start: (options, events) => (events.ended({ reason: 'failed', error: 'No microphone.' }), new FakeDictation(options, events)) });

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
    expect(throwing.failed).toHaveBeenCalledExactlyOnceWith('Could not start dictation: no audio');
    expect(throwing.ended).toHaveBeenCalledExactlyOnceWith('failed');
    expect(throwing.state()).toBe('off');

    const { dictation, words, ended } = start();

    dictation.start();
    FakeDictation.last!.hear(['hello', false]);
    FakeDictation.last!.stop = () => {
      throw new Error('stop failed');
    };
    dictation.stop();
    expect(words()).toEqual(['hello']);
    expect(ended).toHaveBeenCalledExactlyOnceWith('stopped');
  });

  it('waits for the last words of a provider whose words trail the speech: true once it gave them, false for any other end', async () => {
    for (const [end, complete] of [
      [(_: Dictation, run: FakeDictation) => (run.hear(['page', true]), run.end()), true],
      [(_: Dictation, run: FakeDictation) => run.fail('network'), false],
      [(dictation: Dictation) => dictation.finish(), false],
      [(dictation: Dictation) => dictation.start(), false],
      [(dictation: Dictation) => dictation.abort(), false],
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

  it("says a provider's notice while dictation goes on", () => {
    const { dictation, notice, ended, state } = start();

    dictation.start();
    FakeDictation.last!.listen();
    FakeDictation.last!.events.notice('No words heard yet.');
    expect(notice).toHaveBeenCalledExactlyOnceWith('No words heard yet.');
    expect([ended.mock.calls.length, state()]).toEqual([0, 'listening']);
  });
});

describe('the mics of a page', () => {
  it('listen one at a time: a mic that claims it finishes the others, and a claim for none finishes all', () => {
    const group = new MicGroup();
    const ends: string[] = [];
    const first = (): void => void ends.push('first');
    const second = (): void => void ends.push('second');
    let running = true;
    const leave = group.join(first, () => running);

    group.join(second, () => false);
    expect(group.dictating()).toBe(true);
    running = false;
    expect(group.dictating()).toBe(false);
    group.claim(first);
    expect(ends).toEqual(['second']);
    group.claim(null);
    expect(ends).toEqual(['second', 'first', 'second']);
    leave();
    group.claim(null);
    expect(ends).toEqual(['second', 'first', 'second', 'second']);
  });
});
