import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Dictation, HIDDEN_STOP } from '../../../../packages/web/src/conversation/dictation.js';
import type { DictationDeps } from '../../../../packages/web/src/conversation/dictation.js';
import type { MicState } from '../../../../packages/web/src/conversation/voiceControls.js';
import { browserDictation, browserRun } from '../browserDictation.js';
import type { DictationWindow } from '../browserDictation.js';
import { DictationLog } from '../dictationLog.js';
import type { DictationLogPorts, LoggedEnd } from '../dictationLog.js';
import { heldMicrophone } from '../heldMicrophone.js';
import type { HeldMicrophone, HeldStream, HeldTake } from '../heldMicrophone.js';
import { browserEnd, dictationError, dictationRecognition, MAX_RESUMES, MIC_STOPPED, NO_RESULT, NO_RESULT_MS, onIos, PAUSE_MS, PAUSE_STOP, RELISTEN_FAILED, restartsFor, ROLLOVER_MS, speechRecognition, STOP_WAIT_MS } from '../recognition.js';
import type { RecognitionClass, Restarts } from '../recognition.js';
import { sharedRecognition } from '../sharedRecognition.js';
import { FakeRecognition } from './fakeRecognition.js';

/** The page's own dictation (packages/web/src/conversation/dictation.ts) on `Class`, going on in new recognitions as `restarts` say, none by default. */
const dictationOf = (Class: RecognitionClass, one: Omit<DictationDeps, 'provider' | 'ended'> & DictationLogPorts & { restarts?: Restarts; microphone?: HeldMicrophone }): Dictation =>
  new Dictation({
    ...one,
    ended: () => {},
    provider: () => ({
      available: () => true,
      start: (options, events) => browserRun({ Class, now: one.now, restarts: one.restarts ?? { rollover: false, resume: false, relisten: false }, microphone: one.microphone ?? null }, options, events, one),
    }),
  });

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
    notice: vi.fn<(message: string) => void>(),
    noticed: vi.fn<(trace: string) => void>(),
    ended: vi.fn<(end: LoggedEnd) => void>(),
    now: () => clock.at,
    clock,
  };
};

/** Every event traced so far. */
const noted = vi.spyOn(DictationLog.prototype, 'note');
const trace = (): string => noted.mock.calls.map(([code]) => code).join(' ');

/** An end whose provider's detail holds each of `parts`. */
const saying = (...parts: string[]) => ({ detail: expect.stringMatching(new RegExp(parts.map((part) => `(?=.*\\b${part}\\b)`).join(''))) as unknown as string });
/** An end to diagnose, with its trace. */
const NOTABLE = { notable: true, trace: expect.stringMatching(/^\+0 start .* end:[a-z:-]+$/) as unknown as string };

describe('dictation with the browser speech recognition', () => {
  it("finds the standard or the webkit-prefixed recognition, and none in a browser without it, as Firefox", () => {
    class Standard {}
    class Prefixed {}

    expect(speechRecognition({ SpeechRecognition: Standard, webkitSpeechRecognition: Prefixed })).toBe(Standard);
    expect(speechRecognition({ webkitSpeechRecognition: Prefixed })).toBe(Prefixed);
    expect(speechRecognition({})).toBeNull();
    expect(speechRecognition({ SpeechRecognition: 'not a class' })).toBeNull();
    // iOS and iPadOS take dictation too, with the microphone held open (heldMicrophone.ts).
    expect(speechRecognition({ webkitSpeechRecognition: Prefixed, navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', maxTouchPoints: 5 } })).toBe(Prefixed);
  });

  it('tells iPhone and iPad, where iPadOS reports a Mac with a touch screen, from other devices', () => {
    expect(onIos({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', maxTouchPoints: 5 })).toBe(true);
    expect(onIos({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X)', maxTouchPoints: 5 })).toBe(true);
    expect(onIos({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 })).toBe(true);
    expect(onIos({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 })).toBe(false);
    expect(onIos({ userAgent: 'Mozilla/5.0 (Linux; Android 15)', maxTouchPoints: 5 })).toBe(false);
    expect(onIos(undefined)).toBe(false);
  });

  it('offers no recognition on iPhone and iPad where the page cannot hold the microphone open, whose recognition is deaf after the first dictation, and leases on the shared one where it can', () => {
    class Prefixed {}
    class Lease {}
    const iPhone = { webkitSpeechRecognition: Prefixed, navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', maxTouchPoints: 5 } };
    const recognition = vi.fn(() => Lease as unknown as RecognitionClass);
    const microphone = { take: () => ({ held: 'reused' }) as const, done: () => {}, age: () => null, drop: () => {}, recognition };

    expect(dictationRecognition(microphone, iPhone)).toBe(Lease);
    expect(recognition).toHaveBeenCalledWith(Prefixed);
    expect(dictationRecognition(microphone, { navigator: iPhone.navigator })).toBeNull();
    expect(dictationRecognition(null, iPhone)).toBeNull();
    expect(dictationRecognition(null, { webkitSpeechRecognition: Prefixed, navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 15)', maxTouchPoints: 5 } })).toBe(Prefixed);
  });

  it('says why dictation stopped in plain words, for each error and for an end the browser chose after a pause or mid-speech', () => {
    expect(dictationError('not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('service-not-allowed')).toBe('Dictation needs the microphone. Allow it for this page in the browser.');
    expect(dictationError('audio-capture')).toBe('Dictation stopped: no microphone was found.');
    expect(dictationError('network')).toBe('Dictation stopped: the browser could not reach its speech service.');
    expect(dictationError('language-not-supported')).toBe('Dictation stopped: language-not-supported.');
    expect(dictationError('no-speech')).toBe('Dictation stopped: the browser heard no speech.');
    expect(dictationError('aborted')).toBe('Dictation stopped: the browser canceled it.');
    expect(browserEnd(20_000, PAUSE_MS)).toBe('Dictation stopped: the browser stopped listening after a pause.');
    expect(browserEnd(1_000, 900)).toBe('Dictation stopped: the browser ended dictation after 1 second.');
    expect(browserEnd(42_400, 300)).toBe('Dictation stopped: the browser ended dictation after 42 seconds.');
    expect(browserEnd(60_000, 300)).toBe('Dictation stopped: the browser ended dictation after 1 minute.');
    expect(browserEnd(5 * 60_000 + 10_000, 300)).toBe('Dictation stopped: the browser ended dictation after 5 minutes.');
  });

  it('says why each end the operator did not ask for, and gives each end its cause, length, time since the last result and result count', () => {
    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);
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
    expect(one.ended).toHaveBeenLastCalledWith({ reason: 'paused', cause: 'browser-end', ms: 3_000 + PAUSE_MS, sinceResultMs: PAUSE_MS, finals: 0, detail: 'results=2', ...NOTABLE });

    // Mid-speech, as at a session cap.
    run(500, 59_000, 60_000);
    FakeRecognition.last!.end();
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser ended dictation after 2 minutes.');
    expect(one.ended).toHaveBeenLastCalledWith({ reason: 'paused', cause: 'browser-end', ms: 119_500, sinceResultMs: 500, finals: 0, detail: 'results=2', ...NOTABLE });

    // Silence from the start, which some browsers end with no-speech; the end that follows the error changes nothing.
    run(8_000);
    FakeRecognition.last!.fail('no-speech');
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the browser heard no speech.');
    expect(one.ended).toHaveBeenLastCalledWith({ reason: 'failed', cause: 'error:no-speech', ms: 8_000, sinceResultMs: null, finals: 0, detail: 'results=0', ...NOTABLE });
    expect(one.ended).toHaveBeenCalledTimes(3);

    // The mic button's stop says nothing, nor do the errors that only say it ended.
    one.failed.mockClear();
    run(1_000, 100);
    dictation.stop();
    FakeRecognition.last!.fail('aborted');
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'stopped', cause: 'stop', detail: 'results=1' }));
    run(1_000);
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop' }));
    expect(one.failed).not.toHaveBeenCalled();

    // The page's own end: its cause, and what it says, if anything.
    run(1_000, 100);
    dictation.finish('Dictation stopped: the page went into the background.');
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: the page went into the background.');
    expect(one.final).toHaveBeenLastCalledWith('words');
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'page' }));
    run(1_000);
    dictation.finish();
    expect(one.failed).toHaveBeenCalledTimes(1);
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'page' }));
  });

  it('says when the browser started, opened the mic and heard sound, and says a recognition heard no words yet without stopping it', () => {
    vi.useFakeTimers();

    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

    // Listening and the mic open, but no word comes, as Safari on iOS after an earlier dictation was stopped.
    dictation.start();
    one.clock.at += 37;
    FakeRecognition.last!.listen();
    one.clock.at += 10;
    FakeRecognition.last!.openMic();
    one.clock.at += NO_RESULT_MS - 47;
    vi.advanceTimersByTime(NO_RESULT_MS - 1);
    expect(one.notice).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(one.notice).toHaveBeenCalledWith(NO_RESULT);
    expect(one.state()).toBe('listening');
    expect(FakeRecognition.last!.stopped || FakeRecognition.last!.aborted).toBe(false);
    one.clock.at += 2_000;
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.ended).toHaveBeenLastCalledWith({ reason: 'stopped', cause: 'stop', ms: NO_RESULT_MS + 2_000, sinceResultMs: null, finals: 0, detail: `results=0 startEvent=37ms audioStart=47ms noResultAfter=${NO_RESULT_MS}ms`, notable: false, trace: '' });
    expect(one.failed).not.toHaveBeenCalled();

    // Words before the wait, or a stop, say nothing more.
    one.notice.mockClear();
    dictation.start();
    FakeRecognition.last!.sound();
    FakeRecognition.last!.hear(['hello', false]);
    vi.advanceTimersByTime(NO_RESULT_MS);
    dictation.stop();
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop-wait', detail: 'results=1 soundStart=0ms' }));
    dictation.start();
    dictation.stop();
    vi.advanceTimersByTime(NO_RESULT_MS);
    expect(one.notice).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('ignores the events of a recognition it already ended, and a start while one finishes after a stop ends that one', () => {
    FakeRecognition.made.length = 0;
    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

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
    const throwing = dictationOf(Throws, two);

    throwing.start();
    expect(two.state()).toBe('off');
    expect(two.failed).toHaveBeenCalledWith('Dictation did not start: already started');
  });

  describe('the words of recorded result sequences', () => {
    /** Android's restarts, whose recognitions repeat a phrase's words in each final result. */
    const ANDROID = { rollover: false, resume: false, relisten: true };
    /**
     * Runs a recognition through events, each its `resultIndex` and every result so far, in a browser with `restarts`, none by default; gives the
     * final words added and the live words.
     */
    const replayIn = (restarts: Restarts | undefined, ...events: Array<[resultIndex: number, ...results: Array<[text: string, final: boolean]>]>) => {
      const one = { ...deps(), ...(restarts === undefined ? {} : { restarts }) };
      const dictation = dictationOf(FakeRecognition, one);

      dictation.start();
      for (const [resultIndex, ...results] of events) FakeRecognition.last!.heardFrom(resultIndex, ...results);

      return { finals: one.final.mock.calls.map(([words]) => words), live: one.interim.mock.lastCall?.[0] };
    };
    const replay = (...events: Array<[resultIndex: number, ...results: Array<[text: string, final: boolean]>]>) => replayIn(undefined, ...events);
    const replayAndroid = (...events: Array<[resultIndex: number, ...results: Array<[text: string, final: boolean]>]>) => replayIn(ANDROID, ...events);

    it("gives Chrome on Android's phrase once, though it sends each update as a new final result holding the whole phrase so far", () => {
      const updates = ['this', 'this is', 'this is an', 'this is an example', 'this is an example of dictation on Android', 'this is an example of dictation on Android'];
      const events = updates.map((_, i) => [i, ...updates.slice(0, i + 1).map((text) => [text, true] as [string, boolean])] as [number, ...Array<[string, boolean]>]);
      const { finals, live } = replayAndroid(...events);

      expect(finals.join(' ')).toBe('this is an example of dictation on Android');
      expect(live).toBe('');
    });

    it('gives both sentences once each when Chrome on Android starts a new phrase after a pause, and live words without the final ones', () => {
      const { finals, live } = replayAndroid(
        [0, ['first sentence', true]],
        [1, ['first sentence', true], ['first sentence here', true]],
        [2, ['first sentence', true], ['first sentence here', true], ['and then', true]],
        [3, ['first sentence', true], ['first sentence here', true], ['and then', true], ['And then a second', false]],
      );

      expect(finals.join(' ')).toBe('first sentence here and then');
      expect(live).toBe('a second');
    });

    it("keeps desktop Chrome's words: a result's updates while it may change, then final, then the next result", () => {
      const { finals, live } = replay(
        [0, ['fix', false]],
        [0, ['fix the', false]],
        [0, ['fix the login', true]],
        [1, ['fix the login', true], [' page', false]],
        [1, ['fix the login', true], [' page now', true]],
        [2, ['fix the login', true], [' page now', true], [' fixed', false]],
      );

      expect(finals).toEqual(['fix the login', 'page now']);
      expect(live).toBe('fixed');
    });

    it('keeps a result that starts with the last final words mid-word whole', () => {
      const { finals } = replayAndroid([0, ['go', true]], [1, ['go', true], ['going home', true]]);

      expect(finals).toEqual(['go', 'going home']);
    });

    it("keeps each final result's words whole outside Android, though one starts with the words of the one before", () => {
      const { finals, live } = replay([0, ['stop', true]], [1, ['stop', true], ['stop the job', true]], [2, ['stop', true], ['stop the job', true], ['stop', false]]);

      expect(finals).toEqual(['stop', 'stop the job']);
      expect(live).toBe('stop');
    });
  });

  it('adds words that may still change when the browser ends or fails before they are final, and drops them on an abort', () => {
    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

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
    dictation.abort();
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
      const dictation = dictationOf(FakeRecognition, one);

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

    dictation = dictationOf(FakeRecognition, {
      ...one,
      set: (next) => {
        seen.push(`${next} ${FakeRecognition.last!.started}`);
        one.set(next);
        // As the page does when the session can no longer take a message.
        if (next === 'starting') dictation.abort();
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

    dictationOf(Listens, two).start();
    expect(two.state()).toBe('listening');
    // Stopped, a late start event leaves the mic off.
    const three = deps();
    const stopped = dictationOf(FakeRecognition, three);

    stopped.start();
    stopped.stop();
    FakeRecognition.last!.listen();
    expect(three.state()).toBe('off');
  });

  describe('going on in a new recognition', () => {
    const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0';
    const BOTH = { rollover: true, resume: true, relisten: false };
    /** Dictation in a browser with `restarts`, started, its recognitions counted from here. */
    const dictating = (restarts = BOTH) => {
      FakeRecognition.made.length = 0;
      const one = { ...deps(), restarts };
      const dictation = dictationOf(FakeRecognition, one);

      dictation.start();
      FakeRecognition.last!.listen();
      return { one, dictation };
    };
    const words = (one: ReturnType<typeof deps>): string[] => one.final.mock.calls.map(([text]) => text);

    it('rolls over in Edge only, resumes in desktop Chromium browsers, relistens on Android, and none on iOS, Safari or Firefox', () => {
      expect(restartsFor(EDGE)).toEqual({ rollover: true, resume: true, relisten: false });
      expect(restartsFor('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36')).toEqual({ rollover: false, resume: true, relisten: false });

      for (const agent of [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/158.0.0.0 Mobile/15E148 Safari/605.1.15',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
      ]) {
        expect(restartsFor(agent), agent).toEqual({ rollover: false, resume: false, relisten: false });
      }

      for (const agent of [
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36 EdgA/158.0.0.0',
      ]) {
        expect(restartsFor(agent), agent).toEqual({ rollover: false, resume: false, relisten: true });
      }

      // Chrome on Android in desktop mode names itself desktop Linux; a tablet has no fine pointer, a desktop does.
      const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';

      expect(restartsFor(LINUX, false)).toEqual({ rollover: false, resume: false, relisten: true });
      expect(restartsFor(LINUX, true)).toEqual({ rollover: false, resume: true, relisten: false });
      expect(restartsFor('Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', false)).toEqual({ rollover: false, resume: true, relisten: false });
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
        expect(trace()).toContain('go-on:rollover rollover');
        expect(one.state()).toBe('listening');
        expect(one.ended).not.toHaveBeenCalled();
        expect(one.failed).not.toHaveBeenCalled();
        // It starts in a pause, so it does not say it heard nothing.
        vi.advanceTimersByTime(NO_RESULT_MS);
        expect(one.notice).not.toHaveBeenCalled();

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
        expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', finals: 4, detail: 'results=1 rollovers=1 startEvent=0ms' }));
        expect(one.failed).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not roll over where the browser has no limit to avoid, nor after the mic button stopped', () => {
      const { one } = dictating({ rollover: false, resume: true, relisten: false });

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
      expect(trace()).toContain('go-on:resume error:network');
      expect(one.failed).not.toHaveBeenCalled();
      expect(one.ended).not.toHaveBeenCalled();
      expect(one.state()).toBe('listening');
      expect(one.interim).toHaveBeenLastCalledWith('');

      // The new recognition hears only what was said after the drop.
      FakeRecognition.last!.hear(['page', false]);
      one.clock.at += 1_000;
      FakeRecognition.last!.end();
      expect(FakeRecognition.made).toHaveLength(3);
      expect(trace()).toContain('go-on:resume browser-end');

      FakeRecognition.last!.hear(['now', true]);
      dictation.stop();
      FakeRecognition.last!.end();
      expect(words(one)).toEqual(['fix the', 'login', 'page', 'now']);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ...saying('resumes=2') }));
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
      expect(one.ended).toHaveBeenCalledWith(expect.objectContaining({ reason: 'failed', cause: 'error:network', ...saying(`resumes=${MAX_RESUMES + 1}`) }));
      expect(one.state()).toBe('off');
      expect(words(one)).toEqual(['hello', 'again']);
    });

    it('does not resume after a pause, another error, the mic button, Send or a finish, nor in a browser without resumes', () => {
      const ends = (restarts: Restarts, act: (dictation: Dictation, one: ReturnType<typeof deps>) => void): number => {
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

          dictation.abort();
          sent.fail('network');
        }),
      ).toBe(1);
      expect(
        ends(BOTH, (dictation) => {
          const held = FakeRecognition.last!;

          dictation.finish();
          held.end();
        }),
      ).toBe(1);
      expect(
        ends({ rollover: true, resume: false, relisten: false }, (_, one) => {
          FakeRecognition.last!.fail('network');
          expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
        }),
      ).toBe(1);
    });

    it('says why the drop stopped dictation when the resumed recognition does not start, and starts none once the page stopped or ended dictation on the resume', () => {
      class SecondThrows extends FakeRecognition {
        override start(): void {
          if (FakeRecognition.made.length > 1) throw new Error('already started');
          super.start();
        }
      }
      FakeRecognition.made.length = 0;
      const one = { ...deps(), restarts: BOTH };

      dictationOf(SecondThrows, one).start();
      FakeRecognition.last!.hear(['kept', false]);
      FakeRecognition.last!.fail('network');
      expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
      expect(one.ended).toHaveBeenCalledOnce();
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'failed', cause: 'error:network' }));
      expect(one.state()).toBe('off');
      expect(words(one)).toEqual(['kept']);

      // The page sends as it takes the words of the dropped recognition.
      FakeRecognition.made.length = 0;
      const two = { ...deps(), restarts: BOTH };
      const dictation = dictationOf(FakeRecognition, { ...two, final: () => dictation.abort() });

      dictation.start();
      FakeRecognition.last!.hear(['sent', false]);
      FakeRecognition.last!.fail('network');
      expect(FakeRecognition.made).toHaveLength(1);
      expect(FakeRecognition.last!.aborted).toBe(true);
      expect(dictation.running).toBe(false);
      expect(two.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'page' }));

      // The mic button stops it while the words of the dropped recognition are added.
      FakeRecognition.made.length = 0;
      const three = { ...deps(), restarts: BOTH };
      const stopped = dictationOf(FakeRecognition, { ...three, final: (text) => (three.final(text), stopped.stop()) });

      stopped.start();
      FakeRecognition.last!.hear(['last', false]);
      FakeRecognition.last!.fail('network');
      expect(FakeRecognition.made).toHaveLength(1);
      expect(stopped.running).toBe(false);
      expect(three.state()).toBe('off');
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
        expect(two.one.notice).toHaveBeenCalledWith(NO_RESULT);
        expect(two.one.state()).toBe('listening');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('relistening on Android, which ends a recognition after a short silence', () => {
    const ANDROID = { rollover: false, resume: false, relisten: true };
    /** Dictation on Android, started, its recognitions counted from here. */
    const dictating = () => {
      FakeRecognition.made.length = 0;
      const one = { ...deps(), restarts: ANDROID };
      const dictation = dictationOf(FakeRecognition, one);

      dictation.start();
      FakeRecognition.last!.listen();
      return { one, dictation };
    };
    const words = (one: ReturnType<typeof deps>): string[] => one.final.mock.calls.map(([text]) => text);

    it('starts a new recognition at once when the browser ends one at a pause, keeping the words once, quietly, with the mic listening throughout', () => {
      const { one, dictation } = dictating();
      const first = FakeRecognition.last!;

      first.hear(['fix the', true], ['login', false]);
      one.clock.at += 600;
      first.end();
      expect(FakeRecognition.made).toHaveLength(2);
      expect(first.aborted).toBe(true);
      const second = FakeRecognition.last!;

      expect([second.started, second.continuous, second.interimResults]).toEqual([true, true, true]);
      expect(trace()).toContain('go-on:relisten browser-end');
      expect(one.state()).toBe('listening');
      expect(one.failed).not.toHaveBeenCalled();
      expect(one.ended).not.toHaveBeenCalled();

      // A long pause before the end, and a no-speech error, relisten too.
      second.listen();
      second.hear(['page', true]);
      one.clock.at += PAUSE_MS * 2;
      second.end();
      FakeRecognition.last!.hear(['now', true]);
      FakeRecognition.last!.fail('no-speech');
      expect(FakeRecognition.made).toHaveLength(4);
      expect(trace()).toContain('go-on:relisten error:no-speech');
      expect(one.state()).toBe('listening');

      dictation.stop();
      FakeRecognition.last!.end();
      expect(FakeRecognition.made).toHaveLength(4);
      expect(words(one)).toEqual(['fix the', 'login', 'page', 'now']);
      expect(one.ended).toHaveBeenCalledOnce();
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ...saying('rollovers=3') }));
      expect(one.failed).not.toHaveBeenCalled();
    });

    it(`stops after ${MAX_RESUMES} relistens in a row that heard nothing, saying it stopped after a pause, and counts again after one that hears words`, () => {
      const { one } = dictating();

      FakeRecognition.last!.hear(['hello', true]);
      FakeRecognition.last!.end();
      FakeRecognition.last!.end();
      // A recognition that hears words starts the count again.
      FakeRecognition.last!.hear(['again', true]);
      for (let i = 0; i < MAX_RESUMES; i++) FakeRecognition.last!.end();
      expect(FakeRecognition.made).toHaveLength(MAX_RESUMES + 3);
      expect(one.failed).not.toHaveBeenCalled();

      FakeRecognition.last!.end();
      expect(FakeRecognition.made).toHaveLength(MAX_RESUMES + 3);
      expect(one.failed).toHaveBeenCalledWith(PAUSE_STOP);
      expect(one.ended).toHaveBeenCalledWith(expect.objectContaining({ cause: 'browser-end' }));
      expect(one.state()).toBe('off');
      expect(words(one)).toEqual(['hello', 'again']);

      // From the start, silence ends dictation after the same number; a no-speech error says it heard none.
      const two = dictating();

      FakeRecognition.last!.fail('no-speech');
      FakeRecognition.last!.end();
      FakeRecognition.last!.fail('no-speech');
      expect(FakeRecognition.made).toHaveLength(MAX_RESUMES + 1);
      expect(two.one.failed).toHaveBeenCalledWith('Dictation stopped: the browser heard no speech.');
      expect(two.one.ended).toHaveBeenCalledWith(expect.objectContaining({ cause: 'error:no-speech' }));
      expect(two.one.state()).toBe('off');

      // After words, no speech that stops dictation is an end at a pause, which leaves a hold held.
      const three = dictating();

      FakeRecognition.last!.hear(['open the logs', true]);
      FakeRecognition.last!.end();
      FakeRecognition.last!.fail('no-speech');
      FakeRecognition.last!.fail('no-speech');
      expect(FakeRecognition.made).toHaveLength(MAX_RESUMES + 1);
      expect(three.one.failed).toHaveBeenCalledWith(PAUSE_STOP);
      expect(three.one.ended).toHaveBeenCalledWith(expect.objectContaining({ reason: 'paused', cause: 'browser-end' }));

      // Results without words do not show the microphone works, so they do not start the count again.
      const four = dictating();

      for (let i = 0; i <= MAX_RESUMES; i++) {
        FakeRecognition.last!.hear([' ', true]);
        FakeRecognition.last!.end();
      }
      expect(FakeRecognition.made).toHaveLength(MAX_RESUMES + 1);
      expect(four.one.state()).toBe('off');
    });

    it('says the browser did not start listening again when the new recognition does not start', () => {
      class SecondThrows extends FakeRecognition {
        override start(): void {
          if (FakeRecognition.made.length > 1) throw new Error('already started');
          super.start();
        }
      }
      FakeRecognition.made.length = 0;
      const one = { ...deps(), restarts: ANDROID };

      dictationOf(SecondThrows, one).start();
      FakeRecognition.last!.hear(['kept', true]);
      FakeRecognition.last!.end();
      expect(one.failed).toHaveBeenCalledWith(RELISTEN_FAILED);
      expect(one.ended).toHaveBeenCalledWith(expect.objectContaining({ cause: 'browser-end' }));
      expect(one.state()).toBe('off');
    });

    it("does not relisten after the mic button's stop or a hold's release, Send, a finish, or another error", () => {
      const ends = (act: (dictation: Dictation, one: ReturnType<typeof deps>) => void): number => {
        const { one, dictation } = dictating();

        act(dictation, one);
        return FakeRecognition.made.length;
      };

      expect(
        ends((dictation, one) => {
          FakeRecognition.last!.hear(['words', false]);
          dictation.stop();
          FakeRecognition.last!.end();
          expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop' }));
          expect(words(one)).toEqual(['words']);
        }),
      ).toBe(1);
      expect(
        ends((dictation) => {
          dictation.stop();
          FakeRecognition.last!.fail('no-speech');
        }),
      ).toBe(1);
      expect(
        ends((dictation) => {
          const sent = FakeRecognition.last!;

          dictation.abort();
          sent.end();
        }),
      ).toBe(1);
      expect(
        ends((dictation) => {
          const held = FakeRecognition.last!;

          dictation.finish();
          held.end();
        }),
      ).toBe(1);
      expect(
        ends((_, one) => {
          FakeRecognition.last!.fail('network');
          expect(one.failed).toHaveBeenCalledWith('Dictation stopped: the browser could not reach its speech service.');
        }),
      ).toBe(1);
    });
  });

  describe('with the microphone held open between dictations (iPhone and iPad)', () => {
    /** A held microphone that gives `taken`, whose stream is `age` old, and counts the dictations that gave it back. */
    const held = (taken: HeldTake, age: () => number | null = () => 0) => ({ take: vi.fn(() => taken), done: vi.fn(), age, drop: vi.fn<(reason: string) => void>(), recognition: (Class: RecognitionClass) => Class });
    /** A stream still opening, which the test opens or fails. */
    const opening = () => {
      let open!: () => void;
      let fail!: (error: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => {
        open = resolve;
        fail = reject;
      });

      return { taken: { held: 'opened', ready } as const, open, fail };
    };

    it('starts the recognition in the tap on a stream already open, and logs its use and age', () => {
      FakeRecognition.made.length = 0;
      const one = deps();
      const microphone = held({ held: 'reused' }, () => 42_000);
      const dictation = dictationOf(FakeRecognition, { ...one, microphone });

      dictation.start();
      expect(FakeRecognition.made).toHaveLength(1);
      expect(FakeRecognition.last!.started).toBe(true);
      one.clock.at += 3_000;
      dictation.stop();
      FakeRecognition.last!.end();
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ...saying('held=reused', 'heldAge=42000ms') }));
      expect(microphone.take).toHaveBeenCalledOnce();
      expect(microphone.done).toHaveBeenCalledOnce();
    });

    it('starts the recognition once a new stream is live, the mic starting meanwhile', async () => {
      FakeRecognition.made.length = 0;
      const one = deps();
      const stream = opening();
      const microphone = held(stream.taken);
      const dictation = dictationOf(FakeRecognition, { ...one, microphone });

      dictation.start();
      expect(one.state()).toBe('starting');
      expect(dictation.running).toBe(true);
      expect(FakeRecognition.made).toHaveLength(0);
      one.clock.at += 400;
      stream.open();
      await stream.taken.ready;
      expect(FakeRecognition.made).toHaveLength(1);
      expect(FakeRecognition.last!.started).toBe(true);
      FakeRecognition.last!.listen();
      expect(one.state()).toBe('listening');
      FakeRecognition.last!.hear(['hello', true]);
      one.clock.at += 1_000;
      dictation.stop();
      FakeRecognition.last!.end();
      expect(one.final).toHaveBeenCalledWith('hello');
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ...saying('results=1', 'held=opened', 'heldAge=0ms') }));
      expect(microphone.done).toHaveBeenCalledOnce();
    });

    it('logs how long the shared recognition had run: 0 for a new one, its age for the next, none for one whose stream did not open', async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      FakeRecognition.made.length = 0;
      const one = deps();
      const { Lease } = sharedRecognition(FakeRecognition, { now: () => one.clock.at, ended: () => {} });
      const reused = dictationOf(Lease, { ...one, microphone: held({ held: 'reused' }) });

      reused.start();
      FakeRecognition.last!.listen();
      FakeRecognition.last!.hear(['first', true]);
      reused.stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ...saying('recAge=0ms') }));
      one.clock.at += 6_000;
      reused.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(one.state()).toBe('listening');
      FakeRecognition.last!.heardFrom(1, ['first', true], ['second', true]);
      reused.stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(one.final).toHaveBeenLastCalledWith('second');
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', ...saying('recAge=6000ms') }));
      expect(FakeRecognition.made).toHaveLength(1);

      const stream = opening();
      const refused = dictationOf(Lease, { ...one, microphone: held(stream.taken) });

      refused.start();
      stream.fail(new DOMException('Permission denied', 'NotAllowedError'));
      await vi.advanceTimersByTimeAsync(0);
      expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'error:not-allowed', detail: 'results=0' }));
    });

    it('ends at once, starting no recognition, when stopped, finished or aborted while the stream opens', async () => {
      for (const [end, cause] of [[(dictation: Dictation) => dictation.stop(), 'stop'], [(dictation: Dictation) => dictation.finish(HIDDEN_STOP), 'page'], [(dictation: Dictation) => dictation.abort(), 'page']] as const) {
        FakeRecognition.made.length = 0;
        const one = deps();
        const stream = opening();
        const microphone = held(stream.taken);
        const dictation = dictationOf(FakeRecognition, { ...one, microphone });

        dictation.start();
        end(dictation);
        expect(one.state()).toBe('off');
        expect(dictation.running).toBe(false);
        expect(one.ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause, detail: 'results=0' }));
        expect(microphone.done).toHaveBeenCalledOnce();
        stream.open();
        await stream.taken.ready;
        expect(FakeRecognition.made).toHaveLength(0);
        expect(one.ended).toHaveBeenCalledOnce();
      }
    });

    it('says the microphone is needed when the browser refuses it, and why when the stream fails otherwise', async () => {
      for (const [error, cause, said] of [
        [new DOMException('Permission denied', 'NotAllowedError'), 'error:not-allowed', 'Dictation needs the microphone. Allow it for this page in the browser.'],
        [new DOMException('Requested device not found', 'NotFoundError'), 'error:audio-capture', 'Dictation stopped: no microphone was found.'],
        [new DOMException('Could not start audio source', 'NotReadableError'), 'start-failed', 'Dictation did not start: Could not start audio source'],
      ] as const) {
        FakeRecognition.made.length = 0;
        const one = deps();
        const stream = opening();
        const microphone = held(stream.taken);
        const dictation = dictationOf(FakeRecognition, { ...one, microphone });

        dictation.start();
        stream.fail(error);
        await stream.taken.ready.catch(() => {});
        expect(FakeRecognition.made).toHaveLength(0);
        expect(one.failed).toHaveBeenCalledExactlyOnceWith(said);
        expect(one.ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause, detail: 'results=0' }));
        expect(one.state()).toBe('off');
        expect(microphone.done).toHaveBeenCalledOnce();
      }
    });
  });
});

describe("a dictation's trace, for the log", () => {
  const WORDS = /hello|world|please|call|invoice/i;

  it('traces browser events, results as lengths, and the end, with no words, and gives it only with an end to diagnose', () => {
    vi.useFakeTimers();

    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

    dictation.start();
    one.clock.at += 40;
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['hello', false]);
    one.clock.at += 500;
    FakeRecognition.last!.hear(['hello world', true]);
    dictation.stop();
    FakeRecognition.last!.end();

    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'stop', notable: false, trace: '' }));
    expect(trace()).toBe('start rec onstart res i=0 n=1 new=0 live=5 res i=0 n=1 new=11 live=0 stop onend end:stop');

    // The browser not ending a stopped recognition is an end to diagnose.
    dictation.start();
    FakeRecognition.last!.hear(['please call', false]);
    dictation.stop();
    vi.advanceTimersByTime(STOP_WAIT_MS);
    const end = one.ended.mock.lastCall![0];

    expect(end).toMatchObject({ cause: 'stop-wait', notable: true });
    expect(end.trace).toMatch(/^\+0 start .* stop \+0 stop-wait .* end:stop-wait$/);
    expect(end.trace).not.toMatch(WORDS);
    vi.useRealTimers();
  });

  it('notes final words that repeat earlier ones, and live words at the end that repeat the last final, keeping the words', () => {
    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

    // The same phrase sent again as a new final result.
    dictation.start();
    FakeRecognition.last!.hear(['please call the office', true]);
    FakeRecognition.last!.heardFrom(1, ['please call the office', true], ['please call the office', true]);
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.final.mock.calls).toEqual([['please call the office'], ['please call the office']]);
    expect(one.ended.mock.lastCall![0]).toMatchObject({ cause: 'stop', notable: true, trace: expect.stringContaining('dup:final len=22') });

    // The live words at the end repeat the final words given.
    one.final.mockClear();
    dictation.start();
    FakeRecognition.last!.hear(['please call the office', true]);
    FakeRecognition.last!.heardFrom(1, ['please call the office', true], ['please call the office', false]);
    dictation.finish();
    expect(one.final.mock.calls).toEqual([['please call the office'], ['please call the office']]);
    expect(one.ended.mock.lastCall![0]).toMatchObject({ cause: 'page', notable: true, trace: expect.stringContaining('dup:live len=22') });
    expect(one.ended.mock.lastCall![0].trace).not.toMatch(WORDS);

    // A short word said again is speech, not a duplicate.
    dictation.start();
    FakeRecognition.last!.hear(['go', true]);
    FakeRecognition.last!.heardFrom(1, ['go', true], ['go home', true]);
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.ended.mock.lastCall![0]).toMatchObject({ notable: false, trace: '' });
  });

  it('logs the no-words warning once with the trace, while the recognition goes on without an end', () => {
    vi.useFakeTimers();

    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

    dictation.start();
    FakeRecognition.last!.listen();
    vi.advanceTimersByTime(NO_RESULT_MS * 3);
    expect(one.noticed).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\+0 start .* no-result$/));
    expect(one.ended).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('dictation that recovers', () => {
  it('ends through its cleanup when the browser throws making the recognition after the stream opens, then works and lets the stream rest', async () => {
    vi.useFakeTimers();
    let throwing = true;

    class Throwing extends FakeRecognition {
      constructor() {
        if (throwing) throw new Error('recognition unavailable');
        super();
      }
    }

    const released: string[] = [];
    const track = { readyState: 'live', stop: vi.fn() };
    const ports = {
      getUserMedia: async (): Promise<HeldStream> => ({ getTracks: () => [track] }),
      now: () => 0,
      released: (reason: string) => void released.push(reason),
      window: new EventTarget() as unknown as Window,
      document: Object.assign(new EventTarget(), { visibilityState: 'visible' }) as unknown as Document,
    };
    const microphone = heldMicrophone(ports, new AbortController().signal, 1_000);
    const one = deps();
    const dictation = dictationOf(Throwing, { ...one, microphone });

    dictation.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(one.state()).toBe('off');
    expect(dictation.running).toBe(false);
    expect(one.failed).toHaveBeenCalledExactlyOnceWith('Dictation did not start: recognition unavailable');
    expect(one.ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause: 'start-failed', notable: true }));

    throwing = false;
    dictation.start();
    FakeRecognition.last!.hear(['hello', true]);
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.final).toHaveBeenCalledWith('hello');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(released).toEqual(['idle']);
    vi.useRealTimers();
  });

  it('says why and ends when the browser throws making the recognition, with no held stream', () => {
    class Throwing extends FakeRecognition {
      constructor() {
        super();
        throw new Error('recognition unavailable');
      }
    }

    const one = deps();
    const dictation = dictationOf(Throwing, one);

    dictation.start();
    expect([one.state(), dictation.running]).toEqual(['off', false]);
    expect(one.failed).toHaveBeenCalledExactlyOnceWith('Dictation did not start: recognition unavailable');
    expect(one.ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause: 'start-failed', notable: true }));
  });

  it("logs a failed start's own attempt, not the last dictation's results", () => {
    let throwing = false;

    class Sometimes extends FakeRecognition {
      constructor() {
        super();
        if (throwing) throw new Error('recognition unavailable');
      }
    }

    const one = deps();
    const dictation = dictationOf(Sometimes, one);

    dictation.start();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['hello', true]);
    dictation.stop();
    FakeRecognition.last!.end();
    one.clock.at += 30_000;
    throwing = true;
    dictation.start();
    expect(one.ended).toHaveBeenLastCalledWith(expect.objectContaining({ cause: 'start-failed', ms: 0, finals: 0, detail: 'results=0' }));
  });

  it('ends at once with its words when the browser throws on stop', () => {
    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

    dictation.start();
    FakeRecognition.last!.hear(['hello', false]);
    FakeRecognition.last!.stop = () => {
      throw new Error('stop failed');
    };
    dictation.stop();
    expect(dictation.running).toBe(false);
    expect(one.final).toHaveBeenCalledWith('hello');
    expect(one.ended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause: 'stop-failed', notable: true }));
  });

  it('adds a final result sent again at the same index once, and traces it', () => {
    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

    dictation.start();
    FakeRecognition.last!.hear(['hello there', true]);
    FakeRecognition.last!.hear(['hello there', true], ['and more', false]);
    FakeRecognition.last!.hear(['hello there', true], ['and more', true]);
    dictation.stop();
    FakeRecognition.last!.end();
    expect(one.final.mock.calls).toEqual([['hello there'], ['and more']]);
    expect(one.ended.mock.lastCall![0]).toMatchObject({ notable: true, trace: expect.stringContaining('dup:index i=0') });
  });

  it('releases the held stream when the recognition loses its sound, reused or newly opened, so the next dictation opens a new one', async () => {
    for (const reuse of [true, false]) {
      vi.useFakeTimers();
      const opened: Array<{ readyState: string; stop(): void }> = [];
      const released: string[] = [];
      const ports = {
        getUserMedia: async (): Promise<HeldStream> => {
          const track = { readyState: 'live', stop: vi.fn() };

          opened.push(track);
          return { getTracks: () => [track] };
        },
        now: () => 0,
        released: (reason: string) => void released.push(reason),
        window: new EventTarget() as unknown as Window,
        document: Object.assign(new EventTarget(), { visibilityState: 'visible' }) as unknown as Document,
      };
      const microphone = heldMicrophone(ports, new AbortController().signal);
      const one = deps();
      const dictation = dictationOf(FakeRecognition, { ...one, microphone });

      dictation.start();
      await vi.advanceTimersByTimeAsync(0);

      if (reuse) {
        dictation.stop();
        FakeRecognition.last!.end();
        dictation.start();
        expect(one.ended.mock.lastCall![0]).toMatchObject(saying('held=opened'));
      }

      FakeRecognition.last!.hear(['hello', true]);
      FakeRecognition.last!.fail('audio-capture');
      expect(one.failed).toHaveBeenLastCalledWith(MIC_STOPPED);
      expect(released).toEqual(['audio-capture']);
      expect(opened[0]!.stop).toHaveBeenCalled();

      dictation.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(opened).toHaveLength(2);
      expect(dictation.running).toBe(true);
      dictation.abort();
      vi.useRealTimers();
    }
  });

  it('still says no microphone was found for audio-capture without a held stream', () => {
    const one = deps();
    const dictation = dictationOf(FakeRecognition, one);

    dictation.start();
    FakeRecognition.last!.fail('audio-capture');
    expect(one.failed).toHaveBeenLastCalledWith('Dictation stopped: no microphone was found.');
  });
});

describe('the provider for a page', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
  /** A page's window with the browser's recognition, where `getUserMedia` opens each stream the test answers. */
  const windowOf = (userAgent: string, recognition = true) => {
    const opened: Array<{ open(): void; track: { readyState: string; stop(): void } }> = [];
    const window = Object.assign(new EventTarget(), {
      ...(recognition ? { webkitSpeechRecognition: FakeRecognition } : {}),
      document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
      navigator: {
        userAgent,
        maxTouchPoints: 5,
        mediaDevices: {
          getUserMedia: () =>
            new Promise<HeldStream>((resolve) => {
              const track = { readyState: 'live', stop: vi.fn(() => void (track.readyState = 'ended')) };

              opened.push({ track, open: () => resolve({ getTracks: () => [track] }) });
            }),
        },
      },
    }) as unknown as DictationWindow;

    return { window, opened };
  };
  const events = () => ({ listening: vi.fn(), interim: vi.fn(), final: vi.fn(), notice: vi.fn(), ended: vi.fn() });
  const quiet: DictationLogPorts = { now: Date.now, ended: () => {}, noticed: () => {} };
  const settle = () => new Promise((done) => setTimeout(done, 0));

  it('can dictate where the browser has speech recognition, and says why where it is asked without one', () => {
    const signal = new AbortController().signal;

    expect(browserDictation(windowOf('Mozilla/5.0 (Linux; Android 15)').window, signal, quiet).available()).toBe(true);
    const none = browserDictation(windowOf('Mozilla/5.0 Firefox/140.0', false).window, signal, quiet);

    expect(none.available()).toBe(false);
    expect(() => none.start({ language: 'en' }, events())).toThrow('this browser has no speech recognition');
  });

  it('lets go of the microphone and the recognition kept between iPhone dictations when another provider is chosen, one still opening too', async () => {
    FakeRecognition.made.length = 0;
    const { window, opened } = windowOf(IPHONE);
    const ends: LoggedEnd[] = [];
    const provider = browserDictation(window, new AbortController().signal, { ...quiet, ended: (end) => void ends.push(end) });
    const run = provider.start({ language: 'en' }, events());

    opened[0]!.open();
    await settle();
    expect(FakeRecognition.last!.started).toBe(true);
    run.cancel();
    expect([opened[0]!.track.readyState, FakeRecognition.last!.aborted]).toEqual(['live', false]);
    provider.release!();
    expect([opened[0]!.track.readyState, FakeRecognition.last!.aborted]).toEqual(['ended', true]);

    provider.start({ language: 'en' }, events()).cancel();
    provider.release!();
    opened[1]!.open();
    await settle();
    expect(opened[1]!.track.readyState).toBe('ended');
    expect(FakeRecognition.made).toHaveLength(1);

    // The next dictation's line says how the last held microphone was released.
    const next = provider.start({ language: 'en' }, events());

    next.cancel();
    expect(ends.at(-1)!.detail).toMatch(/lastRelease=unselected\/\d+s\/1$/);
  });
});
