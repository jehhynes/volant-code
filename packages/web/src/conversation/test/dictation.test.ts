import { describe, expect, it, vi } from 'vitest';
import { browserEnd, Dictation, dictationError, IOS_BUSY, IOS_PHRASE_END, MAX_RESUMES, MicGroup, NO_RESULT, NO_RESULT_MS, PAUSE_MS, restartsFor, ROLLOVER_MS, speechRecognition, STOP_WAIT_MS } from '../dictation.js';
import type { DictationEnd } from '../dictation.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';
import { CUT_MS, DRAIN_MS, IosSpeech, iosSpeech, isIosWebKit, PRIME_MS, PRIME_TEXT } from '../iosDictation.js';
import type { Utterance } from '../iosDictation.js';
import type { MicState } from '../voiceControls.js';

/** Dictation's deps, holding the mic's state as the composer's slice does, on a clock the test moves. */
const deps = () => {
  let mic: MicState = 'off';
  const clock = { at: 1_000_000 };

  return {
    lang: () => 'en-GB',
    interim: vi.fn<(text: string) => void>(),
    final: vi.fn<(text: string) => void>(),
    state: () => mic,
    set: (next: MicState) => void (mic = next),
    failed: vi.fn<(error: string) => void>(),
    unheard: vi.fn<(message: string) => void>(),
    ended: vi.fn<(end: DictationEnd) => void>(),
    continued: vi.fn<(end: DictationEnd) => void>(),
    now: () => clock.at,
    clock,
  };
};

/** An end whose browser gave none of its start events and that never said it heard nothing. */
const NO_EVENTS = { startEventMs: null, audioStartMs: null, soundStartMs: null, noResultMs: null };
/** An end of a dictation's only recognition, with no final words and no resume. */
const ALONE = { resumed: false, finals: 0, rollovers: 0, resumes: 0 };

describe('dictation with the browser speech recognition', () => {
  it("finds the standard or the webkit-prefixed recognition, and none in a browser without it, as Firefox", () => {
    class Standard {}
    class Prefixed {}

    expect(speechRecognition({ SpeechRecognition: Standard, webkitSpeechRecognition: Prefixed })).toBe(Standard);
    expect(speechRecognition({ webkitSpeechRecognition: Prefixed })).toBe(Prefixed);
    expect(speechRecognition({})).toBeNull();
    expect(speechRecognition({ SpeechRecognition: 'not a class' })).toBeNull();
    expect(new Dictation(null, deps()).supported).toBe(false);
  });

  it('says why dictation stopped in plain words, for each error and for an end the browser chose after a pause or mid-speech', () => {
    expect(dictationError('not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('service-not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('audio-capture')).toBe('Dictation stopped: no microphone was found.');
    expect(dictationError('network')).toBe('Dictation stopped: the browser could not reach its speech service.');
    expect(dictationError('language-not-supported')).toBe('Dictation stopped: language-not-supported.');
    expect(dictationError('no-speech')).toBe('Dictation stopped: the browser heard no speech.');
    expect(dictationError('aborted')).toBe('Dictation stopped: the browser cancelled it.');
    expect(browserEnd(20_000, PAUSE_MS)).toBe('Dictation stopped: the browser stopped listening after a pause.');
    expect(browserEnd(1_000, 900)).toBe('Dictation stopped: the browser ended dictation after 1 second.');
    expect(browserEnd(42_400, 300)).toBe('Dictation stopped: the browser ended dictation after 42 seconds.');
    expect(browserEnd(60_000, 300)).toBe('Dictation stopped: the browser ended dictation after 1 minute.');
    expect(browserEnd(5 * 60_000 + 10_000, 300)).toBe('Dictation stopped: the browser ended dictation after 5 minutes.');
  });

  it('says why each end the operator did not ask for, and gives each end its cause, length, time since the last result and result count', () => {
    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);
    const run = (ms: number, ...heard: number[]): void => {
      dictation.start();
      for (const at of heard) {
        one.clock.at += at;
        FakeRecognition.last!.hear(['words', false]);
      }
      one.clock.at += ms;
    };

    // The browser ends it a while after the last words: after a pause.
    run(PAUSE_MS, 1_000, 2_000);
    FakeRecognition.last!.end();
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser stopped listening after a pause.');
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'browser-end', ms: 3_000 + PAUSE_MS, sinceResultMs: PAUSE_MS, results: 2, ...ALONE, ...NO_EVENTS });

    // Mid-speech, as at a session cap.
    run(500, 59_000, 60_000);
    FakeRecognition.last!.end();
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser ended dictation after 2 minutes.');
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'browser-end', ms: 119_500, sinceResultMs: 500, results: 2, ...ALONE, ...NO_EVENTS });

    // Silence from the start, which some browsers end with no-speech; the end that follows the error changes nothing.
    run(8_000);
    FakeRecognition.last!.fail('no-speech');
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser heard no speech.');
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'error:no-speech', ms: 8_000, sinceResultMs: null, results: 0, ...ALONE, ...NO_EVENTS });
    expect(one.ended).toHaveBeenCalledTimes(3);

    // The mic button's stop says nothing, nor do the errors that only say it ended.
    one.failed.mockClear();
    run(1_000, 100);
    dictation.stop();
    FakeRecognition.last!.fail('aborted');
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', results: 1 }));
    run(1_000);
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop' }));
    expect(one.failed).not.toHaveBeenCalled();

    // The page's own end: its cause, and what it says, if anything.
    run(1_000, 100);
    dictation.finish('hidden', 'Dictation stopped: the page went into the background.');
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the page went into the background.');
    expect(one.final).toHaveBeenLastCalledWith('words');
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'hidden' }));
    run(1_000);
    dictation.finish('list');
    expect(one.failed).toHaveBeenCalledTimes(1);
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'list' }));
  });

  it('says when the browser started, opened the mic and heard sound, and says a recognition heard no words yet without stopping it', () => {
    vi.useFakeTimers();

    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);

    // Listening and the mic open, but no word comes, as Safari on iOS after an earlier dictation was stopped.
    dictation.start();
    one.clock.at += 37;
    FakeRecognition.last!.listen();
    one.clock.at += 10;
    FakeRecognition.last!.openMic();
    one.clock.at += NO_RESULT_MS - 47;
    vi.advanceTimersByTime(NO_RESULT_MS - 1);
    expect(one.unheard).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(one.unheard).toHaveBeenCalledWith(NO_RESULT);
    expect(one.state()).toBe('listening');
    expect(FakeRecognition.last!.stopped || FakeRecognition.last!.aborted).toBe(false);
    one.clock.at += 2_000;
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.ended).toHaveBeenLastCalledWith({ cause: 'stop', ms: NO_RESULT_MS + 2_000, sinceResultMs: null, results: 0, ...ALONE, startEventMs: 37, audioStartMs: 47, soundStartMs: null, noResultMs: NO_RESULT_MS });
    expect(one.failed).not.toHaveBeenCalled();

    // Words before the wait, or a stop, say nothing more.
    one.unheard.mockClear();
    dictation.start();
    FakeRecognition.last!.sound();
    FakeRecognition.last!.hear(['hello', false]);
    vi.advanceTimersByTime(NO_RESULT_MS);
    dictation.stop();
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop-wait', results: 1, soundStartMs: 0, noResultMs: null }));
    dictation.start();
    dictation.stop();
    vi.advanceTimersByTime(NO_RESULT_MS);
    expect(one.unheard).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('lets one mic of the group listen at a time: a mic that claims it finishes the others', () => {
    const group = new MicGroup();
    const ends: string[] = [];
    const first = (): void => void ends.push('first');
    const second = (): void => void ends.push('second');
    const leave = group.join(first);

    group.join(second);
    group.claim(first);
    expect(ends).toEqual(['second']);
    leave();
    group.claim(second);
    expect(ends).toEqual(['second']);
  });

  it('ignores the events of a recognition it already ended, and a start while one finishes after a stop ends that one', () => {
    FakeRecognition.made.length = 0;
    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);

    dictation.start();
    expect(FakeRecognition.last!.lang).toBe('en-GB');
    // A result is proof the browser listens, even with no start event.
    FakeRecognition.last!.hear(['hello', true]);
    expect(one.state()).toBe('listening');
    expect(one.final).toHaveBeenCalledWith('hello');

    // Stopped by the button: the words still being heard are added until it ends.
    dictation.stop();
    expect(one.state()).toBe('off');
    FakeRecognition.last!.hear(['world', true]);
    expect(one.final).toHaveBeenLastCalledWith('world');

    // Started again before the first ended: the first is ended, and its late words are dropped.
    const first = FakeRecognition.last!;

    dictation.start();
    expect(first.aborted).toBe(true);
    first.hear(['late', true]);
    first.fail('network');
    expect(one.final).not.toHaveBeenCalledWith('late');
    expect(one.failed).not.toHaveBeenCalled();
    expect(one.state()).toBe('starting');

    // A start the browser throws on says why and leaves the mic off.
    class Throws extends FakeRecognition {
      override start(): void {
        throw new Error('already started');
      }
    }
    const two = deps();
    const throwing = new Dictation(Throws, two);

    throwing.start();
    expect(two.state()).toBe('off');
    expect(two.failed).toHaveBeenCalledWith('Dictation did not start: already started');
  });

  it('adds words that may still change when the browser ends or fails before they are final, and drops them on an abort', () => {
    const one = deps();
    const dictation = new Dictation(FakeRecognition, one);

    // Ended by the browser with words not yet final: they are added, and no live words are left.
    dictation.start();
    FakeRecognition.last!.hear(['fix the', true], ['login', false]);
    expect(one.interim).toHaveBeenLastCalledWith('login');
    FakeRecognition.last!.end();
    expect(one.final.mock.calls).toEqual([['fix the'], ['login']]);
    expect(one.interim).toHaveBeenLastCalledWith('');
    expect(one.state()).toBe('off');

    // Failed with words not yet final: they are added, and the error is said.
    dictation.start();
    FakeRecognition.last!.hear(['the page', false]);
    FakeRecognition.last!.fail('network');
    expect(one.final).toHaveBeenLastCalledWith('the page');
    expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
    expect(one.interim).toHaveBeenLastCalledWith('');

    // Words made final before the end are added once.
    dictation.start();
    FakeRecognition.last!.hear(['now', false]);
    FakeRecognition.last!.hear(['now', true]);
    FakeRecognition.last!.end();
    expect(one.final.mock.calls.filter(([words]) => words === 'now')).toHaveLength(1);

    // Results before the first changed one keep their words that may still change, and the end adds them all, once each final one is added.
    one.final.mockClear();
    dictation.start();
    FakeRecognition.last!.heardFrom(0, ['done', true], ['fix the', false], [' login', false]);
    FakeRecognition.last!.heardFrom(2, ['done', true], ['fix the', false], [' login page', false]);
    expect(one.interim).toHaveBeenLastCalledWith('fix the login page');
    // The changed result dropped: the earlier one still may change.
    FakeRecognition.last!.heardFrom(2, ['done', true], ['fix the', false]);
    expect(one.interim).toHaveBeenLastCalledWith('fix the');
    FakeRecognition.last!.end();
    expect(one.final.mock.calls).toEqual([['done'], ['fix the']]);

    // An abort, as on leaving the work item, adds nothing.
    one.final.mockClear();
    dictation.start();
    FakeRecognition.last!.hear(['scratch', false]);
    dictation.abort('send');
    expect(one.final).not.toHaveBeenCalled();
    expect(one.interim).toHaveBeenLastCalledWith('');

    // A start while a stopped one finishes adds its words that may still change before it ends it.
    dictation.start();
    const stopped = FakeRecognition.last!;

    stopped.hear(['almost', false]);
    dictation.stop();
    dictation.start();
    expect(stopped.aborted).toBe(true);
    expect(one.final).toHaveBeenLastCalledWith('almost');
  });

  it('adds the words that may still change of a stopped recognition the browser does not end, so they cannot hold Send back', () => {
    vi.useFakeTimers();

    try {
      const one = deps();
      const dictation = new Dictation(FakeRecognition, one);

      dictation.start();
      const recognition = FakeRecognition.last!;

      recognition.hear(['fix the login', false]);
      dictation.stop();
      vi.advanceTimersByTime(STOP_WAIT_MS - 1);
      expect(one.final).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(one.final).toHaveBeenCalledWith('fix the login');
      expect(one.interim).toHaveBeenLastCalledWith('');
      expect(recognition.aborted).toBe(true);
      // Its late events change nothing.
      recognition.hear(['fix the login', true]);
      expect(one.final).toHaveBeenCalledTimes(1);

      // A browser that ends in time leaves nothing for the wait to add.
      dictation.start();
      FakeRecognition.last!.hear(['page', false]);
      dictation.stop();
      FakeRecognition.last!.hear(['page', true]);
      FakeRecognition.last!.end();
      vi.advanceTimersByTime(STOP_WAIT_MS);
      expect(one.final.mock.calls).toEqual([['fix the login'], ['page']]);
      expect(FakeRecognition.last!.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts the browser recognition before the mic says it starts, so a listener that ends dictation then ends the recognition it started, and a browser that listens at once shows listening', () => {
    FakeRecognition.made.length = 0;
    const one = deps();
    let dictation!: Dictation;
    const seen: string[] = [];

    dictation = new Dictation(FakeRecognition, {
      ...one,
      set: (next) => {
        seen.push(`${next} ${FakeRecognition.last!.started}`);
        one.set(next);
        // As the page does when the session can no longer take a message.
        if (next === 'starting') dictation.abort('send');
      },
    });
    dictation.start();
    expect(seen).toEqual(['starting true', 'off true']);
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(one.state()).toBe('off');

    // A browser that says it listens within start.
    class Listens extends FakeRecognition {
      override start(): void {
        super.start();
        this.listen();
      }
    }
    const two = deps();

    new Dictation(Listens, two).start();
    expect(two.state()).toBe('listening');
    // Stopped, a late start event leaves the mic off.
    const three = deps();
    const stopped = new Dictation(FakeRecognition, three);

    stopped.start();
    stopped.stop();
    FakeRecognition.last!.listen();
    expect(three.state()).toBe('off');
  });

  describe('going on in a new recognition', () => {
    const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0';
    const BOTH = { rollover: true, resume: true };
    /** Dictation in a browser with `restarts`, started, its recognitions counted from here. */
    const dictating = (restarts = BOTH) => {
      FakeRecognition.made.length = 0;
      const one = { ...deps(), restarts };
      const dictation = new Dictation(FakeRecognition, one);

      dictation.start();
      FakeRecognition.last!.listen();
      return { one, dictation };
    };
    const words = (one: ReturnType<typeof deps>): string[] => one.final.mock.calls.map(([text]) => text);

    it('rolls over in Edge only, resumes in desktop Chromium browsers, and neither on iOS, Android, Safari or Firefox', () => {
      expect(restartsFor(EDGE)).toEqual({ rollover: true, resume: true });
      expect(restartsFor('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36')).toEqual({ rollover: false, resume: true });

      for (const agent of [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/158.0.0.0 Mobile/15E148 Safari/605.1.15',
        'Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36 EdgA/158.0.0.0',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
      ]) {
        expect(restartsFor(agent), agent).toEqual({ rollover: false, resume: false });
      }
    });

    it(`rolls over at final words with none after them once a recognition ran ${ROLLOVER_MS / 1_000} seconds, not mid-phrase, quietly and keeping every word once`, () => {
      vi.useFakeTimers();

      try {
        const { one, dictation } = dictating();
        const first = FakeRecognition.last!;

        // Before the threshold, a pause changes nothing.
        one.clock.at += ROLLOVER_MS - 1;
        first.hear(['one', true]);
        expect(FakeRecognition.made).toHaveLength(1);

        // After it, final words with a new phrase already being heard are mid-phrase.
        one.clock.at += 1;
        first.heardFrom(1, ['one', true], ['two', true], ['three', false]);
        expect(FakeRecognition.made).toHaveLength(1);
        expect(first.aborted).toBe(false);

        // That phrase made final, with nothing after it: a new recognition takes over.
        one.clock.at += 400;
        first.heardFrom(2, ['one', true], ['two', true], ['three', true]);
        expect(first.aborted).toBe(true);
        expect(FakeRecognition.made).toHaveLength(2);
        const second = FakeRecognition.last!;

        expect(second.started).toBe(true);
        expect([second.continuous, second.interimResults, second.lang]).toEqual([true, true, 'en-GB']);
        expect(one.continued).toHaveBeenCalledWith({ cause: 'rollover', resumed: false, ms: ROLLOVER_MS + 400, sinceResultMs: 0, results: 3, finals: 3, rollovers: 1, resumes: 0, startEventMs: 0, audioStartMs: null, soundStartMs: null, noResultMs: null });
        expect(one.state()).toBe('listening');
        expect(one.ended).not.toHaveBeenCalled();
        expect(one.failed).not.toHaveBeenCalled();
        // It starts in a pause, so it does not say it heard nothing.
        vi.advanceTimersByTime(NO_RESULT_MS);
        expect(one.unheard).not.toHaveBeenCalled();

        // The old recognition's late events change nothing; the new one's words follow, and its end is the dictation's.
        first.hear(['three', true]);
        first.fail('aborted');
        second.listen();
        expect(one.state()).toBe('listening');
        second.hear(['four', true]);
        dictation.stop();
        second.end();
        expect(words(one)).toEqual(['one', 'two', 'three', 'four']);
        expect(one.ended).toHaveBeenCalledOnce();
        expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', resumed: false, results: 1, finals: 1, rollovers: 1, resumes: 0 }));
        expect(one.failed).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not roll over where the browser has no limit to avoid, nor after the mic button stopped', () => {
      const { one } = dictating({ rollover: false, resume: true });

      one.clock.at += ROLLOVER_MS * 3;
      FakeRecognition.last!.hear(['one', true]);
      expect(FakeRecognition.made).toHaveLength(1);

      const two = dictating();

      two.one.clock.at += ROLLOVER_MS;
      two.dictation.stop();
      FakeRecognition.last!.hear(['last', true]);
      expect(FakeRecognition.made).toHaveLength(1);
    });

    it('resumes after a network error or a browser end mid-speech, keeping the words that may still change once, and says it reconnected', () => {
      const { one, dictation } = dictating();
      const first = FakeRecognition.last!;

      first.hear(['fix the', true], ['login', false]);
      one.clock.at += 38_000;
      first.fail('network');
      expect(FakeRecognition.made).toHaveLength(2);
      expect(one.continued).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'error:network', resumed: true, ms: 38_000, results: 1, finals: 1, rollovers: 0, resumes: 1 }));
      expect(one.failed).not.toHaveBeenCalled();
      expect(one.ended).not.toHaveBeenCalled();
      expect(one.state()).toBe('listening');
      expect(one.interim).toHaveBeenLastCalledWith('');

      // The new recognition hears only what was said after the drop.
      FakeRecognition.last!.hear(['page', false]);
      one.clock.at += 1_000;
      FakeRecognition.last!.end();
      expect(FakeRecognition.made).toHaveLength(3);
      expect(one.continued).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'browser-end', resumed: true, results: 1, finals: 0, resumes: 2 }));

      FakeRecognition.last!.hear(['now', true]);
      dictation.stop();
      FakeRecognition.last!.end();
      expect(words(one)).toEqual(['fix the', 'login', 'page', 'now']);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', resumes: 2 }));
      expect(one.failed).not.toHaveBeenCalled();
    });

    it(`stops with the notice after ${MAX_RESUMES} resumes in a row that heard nothing, and counts again after one that hears words`, () => {
      const { one } = dictating();

      FakeRecognition.last!.hear(['hello', true]);
      FakeRecognition.last!.fail('network');
      // A resume that hears words starts the count again.
      FakeRecognition.last!.hear(['again', true]);
      FakeRecognition.last!.fail('network');
      for (let i = 1; i < MAX_RESUMES; i++) FakeRecognition.last!.fail('network');
      expect(FakeRecognition.made).toHaveLength(MAX_RESUMES + 2);
      expect(one.failed).not.toHaveBeenCalled();

      FakeRecognition.last!.fail('network');
      expect(FakeRecognition.made).toHaveLength(MAX_RESUMES + 2);
      expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
      expect(one.ended).toHaveBeenCalledWith(expect.objectContaining({ cause: 'error:network', resumed: false, resumes: MAX_RESUMES + 1 }));
      expect(one.state()).toBe('off');
      expect(words(one)).toEqual(['hello', 'again']);
    });

    it('does not resume after a pause, another error, the mic button, Send or a finish, nor in a browser without resumes', () => {
      const ends = (restarts: { rollover: boolean; resume: boolean }, act: (dictation: Dictation, one: ReturnType<typeof deps>) => void): number => {
        const { one, dictation } = dictating(restarts);

        act(dictation, one);
        return FakeRecognition.made.length;
      };

      expect(
        ends(BOTH, (_, one) => {
          FakeRecognition.last!.hear(['words', true]);
          one.clock.at += PAUSE_MS;
          FakeRecognition.last!.end();
          expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser stopped listening after a pause.');
        }),
      ).toBe(1);
      expect(ends(BOTH, () => FakeRecognition.last!.fail('audio-capture'))).toBe(1);
      expect(
        ends(BOTH, (dictation, one) => {
          dictation.stop();
          FakeRecognition.last!.fail('network');
          expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
        }),
      ).toBe(1);
      expect(
        ends(BOTH, (dictation) => {
          const sent = FakeRecognition.last!;

          dictation.abort('send');
          sent.fail('network');
        }),
      ).toBe(1);
      expect(
        ends(BOTH, (dictation) => {
          const held = FakeRecognition.last!;

          dictation.finish('cancel');
          held.end();
        }),
      ).toBe(1);
      expect(
        ends({ rollover: true, resume: false }, (_, one) => {
          FakeRecognition.last!.fail('network');
          expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
        }),
      ).toBe(1);
    });

    it('says why the drop stopped dictation when the resumed recognition does not start, logging the drop as not resumed, and starts none once the page ended or stopped dictation on the resume', () => {
      class SecondThrows extends FakeRecognition {
        override start(): void {
          if (FakeRecognition.made.length > 1) throw new Error('already started');
          super.start();
        }
      }
      FakeRecognition.made.length = 0;
      const one = { ...deps(), restarts: BOTH };

      new Dictation(SecondThrows, one).start();
      FakeRecognition.last!.hear(['kept', false]);
      FakeRecognition.last!.fail('network');
      expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
      expect(one.continued).not.toHaveBeenCalled();
      expect(one.ended).toHaveBeenCalledOnce();
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'error:network', resumed: false, results: 1, resumes: 0 }));
      expect(one.state()).toBe('off');
      expect(words(one)).toEqual(['kept']);

      // The page sends while it is told of the resume.
      FakeRecognition.made.length = 0;
      const two = { ...deps(), restarts: BOTH };
      const dictation = new Dictation(FakeRecognition, { ...two, continued: () => dictation.abort('send') });

      dictation.start();
      FakeRecognition.last!.fail('network');
      expect(FakeRecognition.made).toHaveLength(2);
      expect(FakeRecognition.last!.aborted).toBe(true);
      expect(dictation.running).toBe(false);
      expect(two.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'send' }));

      // The mic button stops it while the words of the dropped recognition are added.
      FakeRecognition.made.length = 0;
      const three = { ...deps(), restarts: BOTH };
      const stopped = new Dictation(FakeRecognition, { ...three, final: (text) => (three.final(text), stopped.stop()) });

      stopped.start();
      FakeRecognition.last!.hear(['last', false]);
      FakeRecognition.last!.fail('network');
      expect(FakeRecognition.made).toHaveLength(1);
      expect(stopped.running).toBe(false);
      expect(three.state()).toBe('off');
      expect(three.continued).not.toHaveBeenCalled();
      expect(three.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop' }));
      expect(words(three)).toEqual(['last']);
    });

    it('does not resume an end the browser chose before any words, and still says no words came when a resume before any words hears none', () => {
      vi.useFakeTimers();

      try {
        const { one } = dictating();

        one.clock.at += 1_000;
        FakeRecognition.last!.end();
        expect(FakeRecognition.made).toHaveLength(1);
        expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser ended dictation after 1 second.');

        const two = dictating();

        vi.advanceTimersByTime(1_000);
        FakeRecognition.last!.fail('network');
        expect(FakeRecognition.made).toHaveLength(2);
        vi.advanceTimersByTime(NO_RESULT_MS - 1_000);
        expect(two.one.unheard).toHaveBeenCalledWith(NO_RESULT);
        expect(two.one.state()).toBe('listening');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('on iOS, where a recognition hears nothing after an earlier one was stopped (WebKit bug 321436)', () => {
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E1';

    /** A dictation on iOS, with speech synthesis whose utterances the test ends. */
    const ios = (synthesis = true) => {
      const one = deps();
      const utterances: Array<Utterance & { text: string }> = [];
      const speech = { speak: vi.fn<(utterance: Utterance) => void>(), cancel: vi.fn<() => void>() };
      class FakeUtterance implements Utterance {
        volume = 1;
        onend: (() => void) | null = null;
        onerror: ((event: { error: string }) => void) | null = null;
        constructor(readonly text: string) {
          utterances.push(this);
        }
      }
      const shared = new IosSpeech(synthesis ? speech : null, synthesis ? FakeUtterance : null, one.now);
      const make = (more = deps()) => new Dictation(FakeRecognition, { ...more, now: one.now, ios: shared });

      FakeRecognition.made.length = 0;
      return { one, dictation: make(one), make, speech, utterances, spoken: (ms: number) => ((one.clock.at += ms), utterances.at(-1)!.onend!()) };
    };

    it('takes iPhones, iPods and iPads, whose Safari gives a Mac user agent with touch, and no other browser', () => {
      expect(isIosWebKit(IPHONE)).toBe(true);
      expect(isIosWebKit('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) CriOS/120')).toBe(true);
      expect(isIosWebKit('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/27.2 Safari/605.1.15', 5)).toBe(true);
      expect(isIosWebKit('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/27.2 Safari/605.1.15', 0)).toBe(false);
      expect(isIosWebKit('Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile Safari/537.36')).toBe(false);
      expect(iosSpeech({ userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0' }, {})).toBeUndefined();
      expect(iosSpeech({ userAgent: IPHONE }, {})).toBeInstanceOf(IosSpeech);
    });

    it('starts each recognition, one phrase long, at the end of a silent utterance, and logs how long the utterance took', () => {
      const { one, dictation, speech, utterances, spoken } = ios();

      dictation.start();
      expect(one.state()).toBe('starting');
      expect(dictation.running).toBe(true);
      expect(FakeRecognition.made).toHaveLength(0);
      expect(speech.speak).toHaveBeenCalledWith(utterances[0]);
      expect(utterances[0]).toMatchObject({ text: PRIME_TEXT, volume: 1 });

      spoken(800);
      const recognition = FakeRecognition.last!;

      expect(recognition.started).toBe(true);
      expect(recognition.continuous).toBe(false);
      one.clock.at += 1_500;
      recognition.listen();
      expect(one.state()).toBe('listening');
      recognition.hear(['hello there', true]);
      one.clock.at += 1_000;
      recognition.end();

      expect(one.final).toHaveBeenCalledWith('hello there');
      expect(one.failed).toHaveBeenCalledWith(IOS_PHRASE_END);
      expect(one.ended).toHaveBeenLastCalledWith(
        expect.objectContaining({ cause: 'browser-end', ms: 2_500, results: 1, startEventMs: 1_500, ios: { prime: 'spoke', primeMs: 800, waitedMs: null, sinceCutMs: null } }),
      );
    });

    it('never stops or aborts a recognition itself: the mic button, a finish or Send take the words heard so far and let it run on unheard', () => {
      const { one, dictation, spoken } = ios();

      // The mic button, as a hold's release: words heard after it are not taken, since the recognition still listens.
      dictation.start();
      spoken(500);
      FakeRecognition.last!.hear(['one', true], ['two', false]);
      dictation.stop();
      expect(one.state()).toBe('off');
      expect(dictation.running).toBe(false);
      expect(one.final.mock.calls).toEqual([['one'], ['two']]);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', results: 1 }));
      expect(FakeRecognition.last!.stopped || FakeRecognition.last!.aborted).toBe(false);
      FakeRecognition.last!.hear(['one', true], ['two three', true]);
      FakeRecognition.last!.end();
      expect(one.final).toHaveBeenCalledTimes(2);
      expect(one.ended).toHaveBeenCalledTimes(1);
      expect(one.failed).not.toHaveBeenCalled();

      for (const end of [() => dictation.finish('send'), () => dictation.abort('closed')]) {
        dictation.start();
        spoken(500);
        end();
        expect(FakeRecognition.last!.stopped || FakeRecognition.last!.aborted).toBe(false);
        FakeRecognition.last!.hear(['late', true]);
        FakeRecognition.last!.end();
      }

      expect(one.final).not.toHaveBeenCalledWith('late');
    });

    it("waits for an earlier recognition of any of the page's mics to end before the next utterance, and says one that does not end in time stops the start", () => {
      vi.useFakeTimers();

      const { one, dictation, make, speech, utterances, spoken } = ios();
      const card = deps();
      const other = make(card);

      dictation.start();
      spoken(500);
      const first = FakeRecognition.last!;

      dictation.finish('other-mic');
      other.start();
      expect(card.state()).toBe('starting');
      expect(speech.speak).toHaveBeenCalledTimes(1);
      one.clock.at += 700;
      first.end();
      expect(speech.speak).toHaveBeenCalledTimes(2);
      spoken(400);
      const second = FakeRecognition.last!;

      other.stop();
      expect(card.ended).toHaveBeenLastCalledWith(expect.objectContaining({ ios: { prime: 'spoke', primeMs: 400, waitedMs: 700, sinceCutMs: null } }));

      // The browser does not end it in time: the start says so and cuts nothing.
      dictation.start();
      one.clock.at += DRAIN_MS;
      vi.advanceTimersByTime(DRAIN_MS);
      expect(second.aborted).toBe(false);
      expect(utterances).toHaveLength(2);
      expect(one.state()).toBe('off');
      expect(dictation.running).toBe(false);
      expect(one.failed).toHaveBeenLastCalledWith(IOS_BUSY);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'busy', ios: { prime: 'busy', primeMs: null, waitedMs: DRAIN_MS, sinceCutMs: null } }));

      // The next start cuts it, waits for its end, then starts.
      dictation.start();
      expect(second.aborted).toBe(true);
      expect(utterances).toHaveLength(2);
      one.clock.at += 100;
      second.end();
      spoken(300);
      dictation.stop();
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ios: { prime: 'spoke', primeMs: 300, waitedMs: 100, sinceCutMs: 400 } }));

      // One cut that does not end in time stops that start too; the next start takes it as ended, and cuts it only once.
      const third = FakeRecognition.last!;
      let aborts = 0;

      third.abort = () => void aborts++;
      dictation.start();
      one.clock.at += DRAIN_MS;
      vi.advanceTimersByTime(DRAIN_MS);
      dictation.start();
      expect(aborts).toBe(1);
      one.clock.at += CUT_MS;
      vi.advanceTimersByTime(CUT_MS);
      expect(utterances).toHaveLength(3);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'busy' }));
      dictation.start();
      expect(aborts).toBe(1);
      expect(utterances).toHaveLength(4);
      third.end();
      spoken(200);
      expect(FakeRecognition.last).not.toBe(third);
      vi.useRealTimers();
    });

    it('lets a listener that hears the mic start end it before its utterance, and ends a recognition that started at once like any other', () => {
      const { one } = ios(false);
      let dictation: Dictation | null = null;
      const set = one.set;
      const ending = new Dictation(FakeRecognition, {
        ...one,
        set: (mic: MicState) => {
          set(mic);
          if (mic === 'starting') dictation?.finish('other-mic');
        },
        ios: new IosSpeech(null, null, one.now),
      });

      dictation = ending;
      ending.start();
      expect(FakeRecognition.made).toHaveLength(0);
      expect(ending.running).toBe(false);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'other-mic', ios: expect.objectContaining({ prime: 'cancelled' }) }));

      // Without speech synthesis the recognition starts at once, and its end leaves nothing running.
      const bare = ios(false);

      bare.dictation.start();
      FakeRecognition.last!.hear(['hi', true]);
      FakeRecognition.last!.end();
      expect(bare.dictation.running).toBe(false);
      bare.dictation.finish('other-mic');
      expect(bare.one.ended).toHaveBeenCalledTimes(1);
      expect(bare.one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'browser-end', ios: expect.objectContaining({ prime: 'none' }) }));
    });

    it('starts the recognition anyway after an utterance that fails or does not end, or at once without speech synthesis, and a stop before it starts starts none', () => {
      vi.useFakeTimers();

      const { one, dictation, speech, utterances } = ios();
      const ended = () => one.ended.mock.lastCall![0].ios;

      dictation.start();
      utterances.at(-1)!.onerror!({ error: 'synthesis-failed' });
      expect(FakeRecognition.made).toHaveLength(1);
      dictation.stop();
      FakeRecognition.last!.end();
      expect(ended()).toMatchObject({ prime: 'error:synthesis-failed' });

      dictation.start();
      one.clock.at += PRIME_MS;
      vi.advanceTimersByTime(PRIME_MS);
      expect(speech.cancel).toHaveBeenCalled();
      expect(FakeRecognition.made).toHaveLength(2);
      dictation.stop();
      FakeRecognition.last!.end();
      expect(ended()).toEqual({ prime: 'timeout', primeMs: PRIME_MS, waitedMs: null, sinceCutMs: null });

      speech.cancel.mockClear();
      dictation.start();
      dictation.stop();
      expect(speech.cancel).toHaveBeenCalled();
      expect(one.state()).toBe('off');
      expect(dictation.running).toBe(false);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ios: { prime: 'cancelled', primeMs: null, waitedMs: null, sinceCutMs: null } }));
      utterances.at(-1)!.onend?.();
      vi.advanceTimersByTime(PRIME_MS);
      expect(FakeRecognition.made).toHaveLength(2);

      const bare = ios(false);

      bare.dictation.start();
      expect(FakeRecognition.made).toHaveLength(1);
      expect(FakeRecognition.last!.continuous).toBe(false);
      vi.useRealTimers();
    });
  });
});
