// Dictation with the browser's own speech recognition, as the page's mics take it (packages/web/src/plugins/dictationProvider.ts): one
// recognition, or several where a browser's service ends one that should go on (`Restarts`), on iPhone and iPad with the microphone held open
// and one recognition shared between dictations (heldMicrophone.ts).
import type { DictationEvents, DictationOptions, DictationProvider, DictationRun, DictationStop } from '../../../packages/web/src/plugins/dictationProvider.js';
import { DictationLog } from './dictationLog.js';
import type { DictationLogPorts, RunEvents } from './dictationLog.js';
import { heldMicrophone } from './heldMicrophone.js';
import type { HeldMicrophone, HeldUse } from './heldMicrophone.js';
import { afterGiven, browserEnd, dictationError, dictationRecognition, MAX_RESUMES, MIC_STOPPED, microphoneError, NO_RESULT, NO_RESULT_MS, onIos, PAUSE_MS, PAUSE_STOP, RELISTEN_FAILED, restartsFor, ROLLOVER_MS, STOP_WAIT_MS } from './recognition.js';
import type { Recognition, RecognitionClass, Restarts } from './recognition.js';

/** What a run takes besides the page's options: where it goes on in a new recognition, the clock, and the held microphone where there is one. */
export interface RunPorts {
  readonly Class: RecognitionClass;
  readonly restarts: Restarts;
  now(): number;
  readonly microphone: HeldMicrophone | null;
  /** Why the held stream was last released, for the log; '' before any. */
  released?(): string;
}

/** What a new recognition says where it does not start: the drop it was to go on from, and why dictation stopped. */
interface Going {
  readonly cause: string;
  readonly failed: string;
}

/** One dictation; events from a recognition already ended change nothing. */
export class BrowserRun {
  #recognition: Recognition | null = null;
  /** The words of the current recognition that may still change; '' for none. */
  #live = '';
  #stopping: ReturnType<typeof setTimeout> | undefined;
  #noResultTimer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;
  #over = false;
  /** The current recognition's start, its last result and its results so far. */
  #startedAt = 0;
  #lastResultAt: number | null = null;
  #results = 0;
  /** The dictation's rollovers (relistens included) and resumes so far, and its resumes and relistens since the last result. */
  #rollovers = 0;
  #resumes = 0;
  #failing = 0;
  /** Whether any recognition of the dictation gave a result. */
  #heard = false;
  /** When the browser said the current recognition started, opened the mic and heard sound, and the page said no words came yet. */
  #events: { start: number | null; audio: number | null; sound: number | null; noResult: number | null } = { start: null, audio: null, sound: null, noResult: null };
  /** Whether the dictation waits for the held stream to open, and took the stream and has not given it back. */
  #opening = false;
  #took = false;
  /** How the dictation had the held stream, and the ages of the stream and of the shared recognition when the current recognition started. */
  #held: HeldUse = 'none';
  #heldAgeMs: number | null = null;
  #recAgeMs: number | null = null;

  constructor(
    private readonly ports: RunPorts,
    private readonly options: DictationOptions,
    private readonly events: RunEvents,
  ) {}

  /** Starts the first recognition: at once, in the tap, but where a new microphone stream has to be live first. */
  start(): void {
    const { microphone } = this.ports;

    this.#startedAt = this.ports.now();

    if (microphone === null) {
      this.#listen(null);
      return;
    }

    const taken = microphone.take();

    this.#took = true;
    this.events.note(`take:${taken.held}`);

    if (taken.held === 'reused') {
      this.#held = 'reused';
      this.#listen(null);
      return;
    }

    this.#opening = true;
    taken.ready.then(
      () => {
        if (this.#opening) {
          this.events.note('ready');
          this.#opening = false;
          this.#held = 'opened';
          this.#listen(null);
        }
      },
      (error: unknown) => {
        if (this.#opening) {
          const code = microphoneError(error);

          this.events.note(`mic-failed:${String((error as { name?: unknown } | null | undefined)?.name ?? 'unknown')}`);
          this.#end('failed', code === null ? 'start-failed' : `error:${code}`, code === null ? notStarted(error) : dictationError(code));
        }
      },
    );
  }

  /**
   * The words still being heard are finished. A browser that has not ended the recognition after {@link STOP_WAIT_MS} is ended, its live words
   * kept as they are, so they do not stay dimmed. One still waiting for the held stream ends at once.
   */
  stop(): void {
    const recognition = this.#recognition;

    if (recognition === null) {
      this.#end('stopped', 'stop');
      return;
    }

    this.#stopped = true;

    // A browser that throws on stop ends the recognition at once, its words kept.
    try {
      recognition.stop();
    } catch {
      this.events.note('stop-threw', true);
      this.#end('stopped', 'stop-failed');
      recognition.abort();
      return;
    }

    clearTimeout(this.#stopping);
    this.#stopping = setTimeout(() => {
      if (this.#recognition === recognition) {
        this.events.note('stop-wait', true);
        this.#end('stopped', 'stop-wait');
        recognition.abort();
      }
    }, STOP_WAIT_MS);
  }

  /** Whether it ended by this. */
  cancel(): boolean {
    const recognition = this.#recognition;
    const ended = this.#close();

    if (ended) recognition?.abort();
    return ended;
  }

  /** The browser's own times for the current recognition, the restarts so far, and the held microphone's use. */
  detail(): string {
    const ms = (name: string, value: number | null): string[] => (value === null ? [] : [`${name}=${value}ms`]);
    const released = this.ports.released?.() ?? '';

    return [
      `results=${this.#results}`,
      ...(this.#rollovers === 0 ? [] : [`rollovers=${this.#rollovers}`]),
      ...(this.#resumes === 0 ? [] : [`resumes=${this.#resumes}`]),
      ...ms('startEvent', this.#events.start),
      ...ms('audioStart', this.#events.audio),
      ...ms('soundStart', this.#events.sound),
      ...ms('noResultAfter', this.#events.noResult),
      ...(this.#held === 'none' ? [] : [`held=${this.#held}`]),
      ...ms('heldAge', this.#heldAgeMs),
      ...ms('recAge', this.#recAgeMs),
      ...(released === '' ? [] : [`lastRelease=${released}`]),
    ].join(' ');
  }

  /** Starts a recognition: the dictation's first, or, with `going`, one that goes on with it. */
  #listen(going: Going | null): void {
    // The recognition's record starts before it is made, so a browser that throws making it logs this attempt, not the last one.
    this.events.note('rec');
    this.#startedAt = this.ports.now();
    this.#heldAgeMs = this.#held === 'none' ? null : (this.ports.microphone?.age() ?? null);
    this.#recAgeMs = null;
    this.#lastResultAt = null;
    this.#results = 0;
    this.#events = { start: null, audio: null, sound: null, noResult: null };

    try {
      const recognition = new this.ports.Class();

      this.#hear(recognition);
      this.#recognition = recognition;
      recognition.start();
      this.#recAgeMs = recognition.ageMs ?? null;
    } catch (error) {
      if (!this.#over) this.#end('failed', going?.cause ?? 'start-failed', going?.failed ?? notStarted(error));
      return;
    }

    // A recognition can listen and hear nothing, giving no error, so a silent dictation says so while it goes on; the wait of one that goes on
    // in a new recognition goes on too.
    if (going === null && !this.#over) {
      this.#noResultTimer = setTimeout(() => {
        if (this.#recognition !== null && !this.#stopped && !this.#heard) {
          this.#events.noResult = this.ports.now() - this.#startedAt;
          this.events.note('no-result');
          this.events.notice(NO_RESULT);
        }
      }, NO_RESULT_MS);
    }
  }

  #hear(recognition: Recognition): void {
    const { restarts, now, microphone } = this.ports;
    const current = (): boolean => this.#recognition === recognition;
    /**
     * The words of this recognition's last final result, which a later result that repeats them adds to rather than repeats; on Android only, the
     * browser whose restarts relisten, elsewhere each final result is its own words.
     */
    let given = '';
    /** The words of each final result given, by index: a final result never changes, so the same one sent again is not added again. */
    const finalAt = new Map<number, string>();

    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = this.options.language;
    recognition.onstart = () => {
      if (current()) {
        this.events.note('onstart');
        this.#events.start ??= now() - this.#startedAt;
        this.events.listening();
      }
    };
    recognition.onaudiostart = () => void (current() && (this.events.note('audio'), (this.#events.audio ??= now() - this.#startedAt)));
    recognition.onsoundstart = () => void (current() && (this.events.note('sound'), (this.#events.sound ??= now() - this.#startedAt)));
    recognition.onresult = (event) => {
      if (!current()) {
        return;
      }

      let interim = '';
      let final = false;
      /** The lengths of the new final words, for the trace. */
      const added: number[] = [];

      this.#results++;
      // Only words show the microphone works, so a run of empty results still counts toward MAX_RESUMES.
      if (Array.from(event.results).some((result) => result[0].transcript.trim() !== '')) {
        this.#failing = 0;
      }
      this.#heard = true;
      clearTimeout(this.#noResultTimer);
      this.#lastResultAt = now();
      // A result means the browser listens, even where it sent no start event.
      this.events.listening();

      // Chrome's documented method: only the results from `resultIndex` on are new or changed, so only they can be newly final; the words that
      // may still change are those of every result not final, as one before `resultIndex` can still be. Each final result's words are added
      // without those of the one before (afterGiven).
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i]!;
        const text = result[0].transcript;

        if (!result.isFinal) {
          interim += text;
        } else if (i >= event.resultIndex && text.trim() !== '') {
          if (finalAt.get(i) === text.trim()) {
            this.events.note(`dup:index i=${i}`, true);
            continue;
          }

          finalAt.set(i, text.trim());

          const words = afterGiven(given, text);

          final = true;
          given = restarts.relisten ? text.trim() : '';

          if (words !== '') {
            added.push(words.length);
            this.events.final(words);
          }
        }
      }

      this.#live = afterGiven(given, interim);
      this.events.note(`res i=${event.resultIndex} n=${event.results.length} new=${added.join(',') || '0'} live=${this.#live.length}`);
      this.events.interim(this.#live);

      // Final words with none after them are a pause, where a new recognition can take over without cutting a phrase in two.
      if (final && this.#live === '' && current() && !this.#stopped && restarts.rollover && now() - this.#startedAt >= ROLLOVER_MS) {
        this.#goOn('rollover', { cause: 'rollover', failed: RELISTEN_FAILED });
      }
    };
    // An error ends the recognition at once, with why; one after a stop that only says it ended is the stop's end.
    recognition.onerror = ({ error }) => {
      if (!current()) {
        return;
      }

      this.events.note(`err:${error}`);

      const cause = `error:${error}`;
      // The microphone held open stopped giving sound, as the log shows on iPhone: the next dictation opens a new one.
      const heldStopped = error === 'audio-capture' && this.#held !== 'none' && microphone !== null;
      const said = heldStopped ? MIC_STOPPED : dictationError(error);

      if (heldStopped) microphone.drop('audio-capture');

      if (this.#stopped && (error === 'aborted' || error === 'no-speech')) {
        this.#end('stopped', 'stop');
      } else if (error === 'no-speech' && restarts.relisten) {
        // Where the page relistens, no speech after words is a pause, so a hold stays held and its release still sends.
        if (!this.#again('relisten', { cause, failed: RELISTEN_FAILED })) {
          if (this.#heard) this.#end('paused', 'browser-end', PAUSE_STOP);
          else this.#end('failed', cause, said);
        }
      } else if (!(error === 'network' && this.#again('resume', { cause, failed: said }))) {
        this.#end('failed', cause, said);
      }
    };
    recognition.onend = () => {
      if (!current()) {
        return;
      }

      this.events.note('onend');

      if (this.#stopped) {
        this.#end('stopped', 'stop');
        return;
      }

      const at = now();
      const sinceHeard = at - (this.#lastResultAt ?? this.#startedAt);
      // Where the page relistens, the end that stops dictation follows recognitions in a row that heard nothing: a pause.
      const said = restarts.relisten ? PAUSE_STOP : browserEnd(at - this.#startedAt, sinceHeard);
      // Only an end mid-speech is a dropped service; one after a pause, or before any words, is the browser's choice to stop listening, which
      // Android makes after a short silence.
      const goesOn = restarts.relisten
        ? this.#again('relisten', { cause: 'browser-end', failed: RELISTEN_FAILED })
        : this.#lastResultAt !== null && sinceHeard < PAUSE_MS && this.#again('resume', { cause: 'browser-end', failed: said });

      if (!goesOn) this.#end('paused', 'browser-end', said);
    };
  }

  /**
   * Goes on in a new recognition after the browser ended one, unless dictation was stopped or its restarts or {@link MAX_RESUMES} forbid it: a
   * `resume` after a dropped service, a `relisten` after any end where the browser ends at pauses.
   */
  #again(kind: 'resume' | 'relisten', going: Going): boolean {
    if (this.#stopped || !this.ports.restarts[kind] || this.#failing >= MAX_RESUMES) {
      return false;
    }

    this.#failing++;
    this.#goOn(kind, going);
    return true;
  }

  /** Ends the current recognition, its words that may still change given as they are, and starts a new one for the dictation. */
  #goOn(kind: 'rollover' | 'resume' | 'relisten', going: Going): void {
    const recognition = this.#recognition!;
    const words = this.#live;

    if (kind === 'resume') this.#resumes++;
    else this.#rollovers++;

    this.#live = '';
    this.events.note(`go-on:${kind} ${going.cause}`);
    if (words !== '') this.events.final(words);
    this.events.interim('');

    // The page ended the dictation meanwhile, or stopped it.
    if (this.#recognition !== recognition) {
      return;
    }

    this.#recognition = null;
    recognition.abort();

    if (this.#stopped) this.#end('stopped', 'stop');
    else this.#listen(going);
  }

  #end(reason: DictationStop['reason'], cause: string, error?: string): void {
    if (this.#close()) this.events.ended({ reason, cause, ...(error === undefined ? {} : { error }) });
  }

  /** Lets go of the timers, the recognition and the held stream; false when it did before. */
  #close(): boolean {
    if (this.#over) {
      return false;
    }

    this.#over = true;
    clearTimeout(this.#stopping);
    clearTimeout(this.#noResultTimer);
    this.#recognition = null;
    this.#opening = false;

    if (this.#took) {
      this.#took = false;
      this.ports.microphone?.done();
    }

    return true;
  }
}

const notStarted = (error: unknown): string => `Dictation did not start: ${(error as Error | undefined)?.message ?? String(error)}`;

/** The part of the window the provider reads; its speech recognition is looked up at each dictation. */
export type DictationWindow = Pick<Window, 'addEventListener'> & { readonly document: Pick<Document, 'addEventListener' | 'visibilityState'>; readonly navigator: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> & { readonly mediaDevices?: Pick<MediaDevices, 'getUserMedia'> }; matchMedia?(query: string): { readonly matches: boolean } };

/** A dictation on `Class`, started, with its lines in `log`. */
export function browserRun(ports: RunPorts, options: DictationOptions, page: DictationEvents, log: DictationLogPorts): DictationRun {
  const events = new DictationLog(page, log);
  const run = new BrowserRun(ports, options, events);

  events.detail = () => run.detail();
  run.start();
  return {
    stop: () => {
      events.note('stop');
      run.stop();
    },
    cancel: () => void (run.cancel() && events.cancelled()),
  };
}

/** The provider for the page in `window`, which holds nothing more once `signal` aborts. */
export function browserDictation(window: DictationWindow, signal: AbortSignal, log: DictationLogPorts): DictationProvider {
  const { now } = log;
  const { navigator, document } = window;
  const media = navigator.mediaDevices;
  let released = '';
  const microphone =
    onIos(navigator) && typeof media?.getUserMedia === 'function'
      ? heldMicrophone(
          { getUserMedia: (constraints) => media.getUserMedia(constraints), now, window, document, released: (reason, heldMs, dictations) => (released = `${reason}/${Math.round(heldMs / 1_000)}s/${dictations}`) },
          signal,
        )
      : null;
  const recognition = (): RecognitionClass | null => dictationRecognition(microphone, window);

  return {
    available: () => recognition() !== null,
    start(options, events) {
      const Class = recognition();

      if (Class === null) throw new Error('this browser has no speech recognition');

      return browserRun({ Class, now, microphone, released: () => released, restarts: restartsFor(navigator.userAgent, window.matchMedia?.('(any-pointer: fine)').matches ?? true) }, options, events, log);
    },
    release: () => microphone?.drop('unselected'),
  };
}
