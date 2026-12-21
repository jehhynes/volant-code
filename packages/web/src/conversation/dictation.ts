// Dictation with the browser's own speech recognition: Chrome, Edge and Safari have it, Firefox does not. What
// you say with the composer's mic goes into its box, where you edit it and press Send; nothing is sent by itself. A question card's mic
// (cardDictation.ts) puts it into the card's Comment field. The hold-to-talk button (holdToTalk.tsx) sends what you say on its release.
import type { HeldMicrophone, HeldUse } from './heldMicrophone.js';
import type { MicState } from './voiceControls.js';

/** The part of the Web Speech API's `SpeechRecognition` the page uses. */
export interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  /** The browser opened the microphone, and heard sound; where it gives them. */
  onaudiostart?: (() => void) | null;
  onsoundstart?: (() => void) | null;
  onresult: ((event: RecognitionResults) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
  /** On iPhone and iPad (sharedRecognition.ts), how long the shared recognition had run when this one started: 0 for a new one. */
  readonly ageMs?: number | null;
}

/** A `SpeechRecognitionEvent`: the results from `resultIndex` on are new or changed. */
export interface RecognitionResults {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}

export type RecognitionClass = new () => Recognition;

/**
 * Whether the browser runs on iOS or iPadOS, where every browser is WebKit; iPadOS reports a Mac, told apart by its touch screen. WebKit's
 * recognition hears only the first dictation after the app opens unless a microphone stream stays open, and often nothing when it starts soon
 * after another ended (WebKit bug 321436), so the page holds a stream open there and keeps one recognition running (heldMicrophone.ts).
 */
export function onIos(navigator: { userAgent?: string; maxTouchPoints?: number } | undefined): boolean {
  const agent = navigator?.userAgent ?? '';

  return /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && (navigator?.maxTouchPoints ?? 0) > 1);
}

/**
 * The speech recognition the page's mics use: the browser's, or null where it has none, and on iOS where the page cannot hold the microphone
 * open (`microphone` null, as without `getUserMedia`), since its recognition is deaf after the first dictation then. With a held microphone
 * (iOS), leases on one recognition the mics share.
 */
export function dictationRecognition(microphone: HeldMicrophone | null, scope: object = globalThis): RecognitionClass | null {
  const found = speechRecognition(scope);

  if (microphone === null) {
    return onIos((scope as { navigator?: { userAgent?: string; maxTouchPoints?: number } }).navigator) ? null : found;
  }

  return found === null ? null : microphone.recognition(found);
}

/** The browser's speech recognition, or null where it has none. */
export function speechRecognition(scope: object = globalThis): RecognitionClass | null {
  const found = (scope as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition ?? (scope as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;

  return typeof found === 'function' ? (found as RecognitionClass) : null;
}

/** Why dictation stopped, for a recognition error. */
export function dictationError(error: string): string {
  switch (error) {
    case 'aborted':
      return 'Dictation stopped: the browser canceled it.';
    case 'no-speech':
      return 'Dictation stopped: the browser heard no speech.';
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Dictation needs the microphone. Allow it for this page in the browser.';
    case 'audio-capture':
      return 'Dictation stopped: no microphone was found.';
    case 'network':
      return 'Dictation stopped: the browser could not reach its speech service.';
    default:
      return `Dictation stopped: ${error}.`;
  }
}

/** The recognition error code for a `getUserMedia` failure, as `NotAllowedError` for a refused microphone; null for one with none. */
function microphoneError(error: unknown): string | null {
  switch ((error as { name?: unknown } | null | undefined)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'not-allowed';
    case 'NotFoundError':
      return 'audio-capture';
    default:
      return null;
  }
}

/** How long since the last words were heard before an end the browser chose counts as an end after a pause, not one mid-speech. */
export const PAUSE_MS = 5_000;

/** A duration in whole seconds under a minute, else in whole minutes. */
export function spoken(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  const minutes = Math.round(ms / 60_000);

  return seconds < 60 ? `${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Said when the recognition loses the microphone held open on iPhone and iPad, which the page then releases. */
export const MIC_STOPPED = 'Dictation stopped: the microphone stopped. Tap the mic to start again.';

/** Said when a tap finds the mic shown on with nothing running, which it then turns off. */
export const STUCK_STOP = 'Dictation stopped: the mic had stopped listening without turning off.';

/** Said when a new recognition for a dictation that goes on does not start. */
export const RELISTEN_FAILED = 'Dictation stopped: the browser did not start listening again.';

/** Said when the browser stops listening after a pause. */
export const PAUSE_STOP = 'Dictation stopped: the browser stopped listening after a pause.';

/** Why dictation stopped, for an end the browser chose: after a pause, or `ms` after it started while words were still coming. */
export function browserEnd(ms: number, sinceHeardMs: number): string {
  return sinceHeardMs >= PAUSE_MS ? PAUSE_STOP : `Dictation stopped: the browser ended dictation after ${spoken(ms)}.`;
}

/** Said when dictation stops because the session shown no longer takes a message. */
export const SESSION_STOP = 'Dictation stopped: the session no longer takes messages.';

/** Said when the page is hidden during dictation, as when you switch apps. */
export const HIDDEN_STOP = 'Dictation stopped: the page went into the background.';

/** How long after its start a recognition that gave no result yet says so, without stopping. */
export const NO_RESULT_MS = 8_000;

/**
 * Said when a recognition gave no result {@link NO_RESULT_MS} after it started. Safari on iOS 27 can open the mic and hear nothing after an
 * earlier dictation was stopped, until it rests for about a minute (WebKit bug 321436).
 */
export const NO_RESULT = "No words heard yet. If you are speaking, the browser is not taking dictation: stop, then try again in a minute, or use the keyboard's mic key.";

/**
 * How long a recognition runs before the page ends it at the next pause after final words and starts another, where the browser's speech
 * service cuts a long stretch of speech: Edge's (Microsoft's) drops continuous dictation after about 30 seconds.
 */
export const ROLLOVER_MS = 25_000;

/**
 * How many recognitions in a row the page starts after a dropped or ended one without a result between them; the next drop or end ends
 * dictation, so a microphone that hears nothing does not restart forever.
 */
export const MAX_RESUMES = 2;

/**
 * Where the page starts a new recognition for a dictation that goes on: `rollover` at a pause after {@link ROLLOVER_MS}, `resume` after a
 * dropped service (a `network` error, or an end the browser chose mid-speech), and `relisten` after any end the browser chose, or a
 * `no-speech` error, while the mic is still on.
 */
export interface Restarts {
  readonly rollover: boolean;
  readonly resume: boolean;
  readonly relisten: boolean;
}

/**
 * The restarts for a browser, from its user agent: resumes in a desktop Chromium browser, as Chrome and Edge, and rollovers in Edge only, whose
 * service has the limit. Relistens on Android: Chrome before 157 ends a continuous recognition at Android's end of speech, after a short
 * silence, and Chrome 157 and later asks Android to keep it at least 5 minutes (Chromium's SpeechRecognitionImpl.java, commit becd144e64);
 * each new recognition plays Android's start sound, which a page cannot turn off (research M195). Chrome on Android in desktop mode, the
 * default on large tablets, names itself desktop Linux, so Linux without a fine pointer (a mouse or touchpad) counts as Android. None on iOS,
 * where every browser is WebKit, which can hear nothing after a recognition was stopped (WebKit bug 321436), nor in Safari or Firefox.
 */
export function restartsFor(userAgent: string, finePointer = true): Restarts {
  const android = /Android/.test(userAgent) || (/\bLinux\b/.test(userAgent) && !/\bCrOS\b/.test(userAgent) && !finePointer);
  const desktopChromium = !android && /\bChrome\//.test(userAgent) && !/iPhone|iPad|iPod|CriOS|EdgiOS/.test(userAgent);

  return { rollover: desktopChromium && /\bEdg\//.test(userAgent), resume: desktopChromium, relisten: android };
}

/**
 * How a recognition ended, for the server log: `cause` is `error:<the browser's code>`, `browser-end` for an end the browser chose, `rollover`
 * for one the page ended at a pause to start another, or the page's action, such as `stop` for the mic button or `hidden`; whether a new
 * recognition resumed the dictation after it; then how long it ran, how long since its last result (null with none) and how many results it
 * gave, and how many of them were final; how many rollovers, relistens included, and resumes the dictation had so far, this one's included; how long after its start
 * the browser said it started, opened the mic and heard sound, and the page said it heard no words yet, each null where it did not; and how
 * the dictation had the held microphone stream ({@link HeldUse}) and how old the stream was when this recognition started, null with none; and how
 * long the shared recognition (sharedRecognition.ts) had run when this one started, 0 for a new one, null with none.
 */
export interface DictationEnd {
  readonly cause: string;
  readonly resumed: boolean;
  readonly ms: number;
  readonly sinceResultMs: number | null;
  readonly results: number;
  readonly finals: number;
  readonly rollovers: number;
  readonly resumes: number;
  readonly startEventMs: number | null;
  readonly audioStartMs: number | null;
  readonly soundStartMs: number | null;
  readonly noResultMs: number | null;
  readonly held: HeldUse;
  readonly heldAgeMs: number | null;
  readonly recAgeMs: number | null;
  /**
   * Whether the end is one to diagnose: it said why it stopped, a duplicate check fired, or the browser did not end a stopped recognition or
   * start one; and then the dictation's trace ({@link Dictation.trace}), else ''.
   */
  readonly notable: boolean;
  readonly trace: string;
}

/** How many events a dictation's trace keeps, and the longest trace the log takes, in characters. */
export const TRACE_EVENTS = 80;
export const TRACE_CHARS = 1_800;

/** Words as the duplicate checks compare them: lower case, spaces collapsed. */
const plain = (words: string): string => words.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether `words` repeat `earlier`: the same, or, 12 characters or more, inside it, so a short common word said again does not count. For the
 * trace alone; the words are kept, as speech can repeat itself.
 */
const repeats = (earlier: string, words: string): boolean => words !== '' && (earlier === words || (words.length >= 12 && earlier.includes(words)));

/**
 * The page's mics, so one recognition listens at a time: each joins with its finish, which ends its dictation at once with its words kept,
 * and a mic about to start finishes the others.
 */
export class MicGroup {
  readonly #mics = new Set<() => void>();

  /** Adds a mic's finish; gives its removal. */
  join(finish: () => void): () => void {
    this.#mics.add(finish);
    return () => void this.#mics.delete(finish);
  }

  /** Finishes every mic but the one whose finish is `mine`. */
  claim(mine: () => void): void {
    for (const finish of [...this.#mics]) if (finish !== mine) finish();
  }
}

/**
 * A result's words, trimmed, after the words `given` of the recognition's last final result where it starts with them, ignoring case. A
 * workaround for Chrome on Android: Android's recognizer can flag each growing hypothesis final, and Blink appends each as a new final result
 * holding the phrase so far, so joining the final results' words, as the W3C Web Speech API's model allows, repeats the phrase (research M194).
 * A new phrase after a pause starts afresh; a phrase said again as its own result, as "go" then "go home", loses the repeated words, so only
 * Android's recognitions take it.
 */
function afterGiven(given: string, text: string): string {
  const words = text.trim();
  const repeats = given !== '' && words.toLowerCase().startsWith(given.toLowerCase()) && (words.length === given.length || /\s/.test(words[given.length]!));

  return repeats ? words.slice(given.length).trim() : words;
}

/** How long a recognition stopped by the mic button has to end before its live words are added and it is ended. */
export const STOP_WAIT_MS = 3_000;

export interface DictationDeps {
  /** The language to recognize, as `navigator.language`. */
  lang(): string;
  /** The words heard so far that may still change; empty clears them. */
  interim(text: string): void;
  /** Words that will not change, to add to the box. */
  final(text: string): void;
  /** The mic's state, which the composer's slice holds, and its change. */
  state(): MicState;
  set(state: MicState): void;
  /** Dictation stopped for this reason, which the operator did not ask for. */
  failed(error: string): void;
  /** Dictation goes on but heard nothing yet, which this says ({@link NO_RESULT}). */
  unheard?(message: string): void;
  /** Something went wrong that ends no recognition, as `no-result` ({@link NO_RESULT} said), with the dictation's trace, for the log. */
  problem?(problem: string, trace: string): void;
  /** The dictation ended: its last recognition ended and every word it heard was given, after `failed` for one that said why. */
  ended?(end: DictationEnd): void;
  /** A recognition ended and a new one goes on with the dictation, its words given: a rollover, or a resume after a dropped service. */
  continued?(end: DictationEnd): void;
  /** Where the dictation goes on in a new recognition; none by default. */
  readonly restarts?: Restarts;
  /** The clock, in epoch milliseconds. */
  now?(): number;
  /** The microphone stream held open between dictations, which a dictation takes before its recognition starts; none by default. */
  readonly microphone?: HeldMicrophone | null;
}

/**
 * One dictation at a time, started and stopped by its button, in one recognition, or in several where {@link Restarts} let a new one go on with
 * it; events from a recognition already ended change nothing.
 */
export class Dictation {
  #recognition: Recognition | null = null;
  /** The words of the current recognition that may still change; '' for none. */
  #live = '';
  #stopping: ReturnType<typeof setTimeout> | undefined;
  /** Whether the mic button stopped the current recognition, so its end is the operator's. */
  #stopped = false;
  #startedAt = 0;
  #lastResultAt: number | null = null;
  #results = 0;
  #finals = 0;
  /** The dictation's rollovers (relistens included) and resumes so far, and its resumes and relistens since the last result. */
  #rollovers = 0;
  #resumes = 0;
  #failing = 0;
  /** Whether any recognition of the dictation gave a result. */
  #heard = false;
  /** When the browser said it started, opened the mic and heard sound, and the page said no words came yet; null until then. */
  #events: { start: number | null; audio: number | null; sound: number | null; noResult: number | null } = { start: null, audio: null, sound: null, noResult: null };
  #noResultTimer: ReturnType<typeof setTimeout> | undefined;
  /** The dictation waiting for the held stream to open before its recognition starts; null when none waits. */
  #opening: object | null = null;
  /** Whether the dictation took the held stream and has not given it back. */
  #took = false;
  /** How the dictation had the held stream, and the stream's age when the current recognition started; null with none open. */
  #held: HeldUse = 'none';
  #heldAgeMs: number | null = null;
  #recAgeMs: number | null = null;
  /** The dictation's events, without words, each `+<ms since its start> <code>`, and when it started. */
  #trail: string[] = [];
  #tracedFrom = 0;
  /** The words of the dictation's final results so far, as the duplicate checks compare them, and whether one fired. */
  #given: string[] = [];
  #dup = false;
  /** How many times a recognition or a wait for the stream ended, so a throw after an end does not end it again. */
  #ends = 0;

  constructor(
    private readonly Class: RecognitionClass | null,
    private readonly deps: DictationDeps,
  ) {}

  /**
   * The dictation's trace, for the log: its newest events that fit {@link TRACE_CHARS}, without words: presses its owner noted, the browser's
   * events, results as counts and lengths, errors, stops and the mic's states.
   */
  trace(): string {
    const kept: string[] = [];
    let length = 0;

    for (let i = this.#trail.length - 1; i >= 0; i--) {
      const event = this.#trail[i]!;

      if (length + event.length + 1 > TRACE_CHARS - 2) {
        kept.unshift('…');
        break;
      }

      kept.unshift(event);
      length += event.length + 1;
    }

    return kept.join(' ');
  }

  /** Adds an event to the trace, as a press of the mic; letters, digits, `:` and `-`. */
  note(code: string): void {
    const at = Math.max(0, Math.round(this.#now() - this.#tracedFrom));

    this.#trail.push(`+${at} ${code.replace(/[^A-Za-z0-9:=, -]/g, '-').slice(0, 60)}`);
    if (this.#trail.length > TRACE_EVENTS) this.#trail.shift();
  }

  /** Sets the mic's state, noting it in the trace. */
  #set(state: MicState): void {
    this.note(`state:${state}`);
    this.deps.set(state);
  }

  /** Whether this browser can take dictation. */
  get supported(): boolean {
    return this.Class !== null;
  }

  /** Whether a recognition has not ended yet, including one stopped and still giving its last words, or one waits for the held stream. */
  get running(): boolean {
    return this.#recognition !== null || this.#opening !== null;
  }

  start(): void {
    this.#unstick();

    if (this.Class === null || this.deps.state() !== 'off') {
      return;
    }

    // One still finishing after a stop ends now, its words that may still change added.
    this.#close(true, 'stop');
    this.#trail = [];
    this.#tracedFrom = this.#now();
    this.#given = [];
    this.#dup = false;
    this.note('start');
    this.#rollovers = 0;
    this.#resumes = 0;
    this.#failing = 0;
    this.#heard = false;

    const microphone = this.deps.microphone;

    if (microphone == null) {
      this.#held = 'none';
      this.#listen(this.Class, null);
      return;
    }

    const taken = microphone.take();

    this.#took = true;
    this.note(`take:${taken.held}`);

    // A stream already open starts the recognition at once, in the tap; a new one starts it once the stream is live.
    if (taken.held === 'reused') {
      this.#held = 'reused';
      this.#listen(this.Class, null);
      return;
    }

    const Class = this.Class;
    const opening = {};

    // Until the stream is live, the dictation had none.
    this.#held = 'none';
    this.#heldAgeMs = null;
    this.#recAgeMs = null;
    this.#opening = opening;
    this.#startedAt = this.#now();
    this.#lastResultAt = null;
    this.#results = 0;
    this.#finals = 0;
    this.#events = { start: null, audio: null, sound: null, noResult: null };
    this.#set('starting');
    taken.ready.then(
      () => {
        if (this.#opening === opening) {
          this.note('ready');
          this.#opening = null;
          this.#held = 'opened';
          this.#listen(Class, null);
        }
      },
      (error: unknown) => {
        if (this.#opening === opening) {
          const code = microphoneError(error);

          this.note(`mic-failed:${String((error as { name?: unknown } | null | undefined)?.name ?? 'unknown')}`);
          this.#end(false, code === null ? 'start-failed' : `error:${code}`, code === null ? `Dictation did not start: ${(error as Error | undefined)?.message ?? String(error)}` : dictationError(code));
        }
      },
    );
  }

  /**
   * Starts a recognition: the dictation's first, or, with `going`, one that goes on with it, which the mic already shows as listening. Once it
   * starts, `going.ended` is the last one's end; if it does not, the dictation ends with `going.stopped` as the last one's end, saying `going.failed`.
   */
  #listen(Class: RecognitionClass, going: { ended: DictationEnd; stopped: DictationEnd; failed: string } | null): void {
    const ends = this.#ends;

    try {
      this.#listenNow(Class, going);
    } catch (error) {
      // A browser that throws while the recognition is made or set up, or a mic's owner that throws while told of it, ends the dictation, so
      // the mic never shows on with nothing running and its owner hears of the end, unless it ended already.
      const recognition = this.#recognition;

      this.note('listen-threw');

      if (this.#ends === ends) {
        if (going === null) {
          this.#end(false, 'start-failed', `Dictation did not start: ${(error as Error | undefined)?.message ?? String(error)}`);
        } else {
          this.#end(false, going.stopped.cause, going.failed, going.stopped);
        }

        try {
          recognition?.abort();
        } catch {
          // It is ended already.
        }
      }
    }
  }

  #listenNow(Class: RecognitionClass, going: { ended: DictationEnd; stopped: DictationEnd; failed: string } | null): void {
    // The recognition's record starts before it is made, so a browser that throws making it logs this attempt, not the last one.
    this.note('rec');
    this.#stopped = false;
    this.#startedAt = this.#now();
    this.#heldAgeMs = this.#held === 'none' ? null : (this.deps.microphone?.age() ?? null);
    this.#recAgeMs = null;
    this.#lastResultAt = null;
    this.#results = 0;
    this.#finals = 0;
    this.#events = { start: null, audio: null, sound: null, noResult: null };
    const recognition = new Class();
    const first = going === null;
    const current = (): boolean => this.#recognition === recognition;
    // Whether the mic shows this recognition yet: the browser starts it before its subscribers hear of it, since one may end it.
    let shown = !first;
    /**
     * The words of this recognition's last final result, which a later result that repeats them adds to rather than repeats; on Android only, the
     * browser whose restarts relisten, elsewhere each final result is its own words.
     */
    let given = '';
    const repeats = this.deps.restarts?.relisten === true;
    /** The words of each final result given, by index: a final result never changes, so the same one sent again is not added again. */
    const finalAt = new Map<number, string>();
    /** The browser listens: the mic says so, unless it was stopped meanwhile. */
    const listening = (): void => {
      if (this.deps.state() === 'starting' || !shown) {
        shown = true;
        this.#set('listening');
      }
    };

    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = this.deps.lang();
    recognition.onstart = () => {
      if (current()) {
        this.note('onstart');
        this.#events.start ??= this.#now() - this.#startedAt;
        listening();
      }
    };
    recognition.onaudiostart = () => void (current() && (this.note('audio'), (this.#events.audio ??= this.#now() - this.#startedAt)));
    recognition.onsoundstart = () => void (current() && (this.note('sound'), (this.#events.sound ??= this.#now() - this.#startedAt)));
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
      this.#lastResultAt = this.#now();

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
            this.#dup = true;
            this.note(`dup:index i=${i}`);
            continue;
          }

          finalAt.set(i, text.trim());

          const words = afterGiven(given, text);

          this.#finals++;
          final = true;
          given = repeats ? text.trim() : '';

          if (words !== '') {
            added.push(words.length);
            this.#check('final', words);
            this.deps.final(words);
          }
        }
      }

      // A result means the browser listens, even where it sent no start event.
      listening();

      this.#live = afterGiven(given, interim);
      this.note(`res i=${event.resultIndex} n=${event.results.length} new=${added.join(',') || '0'} live=${this.#live.length}`);
      this.deps.interim(this.#live);

      // Final words with none after them are a pause, where a new recognition can take over without cutting a phrase in two.
      if (final && this.#live === '' && current() && !this.#stopped && this.deps.restarts?.rollover === true && this.#now() - this.#startedAt >= ROLLOVER_MS) {
        this.#goOn(Class, 'rollover', 'rollover', RELISTEN_FAILED);
      }
    };
    // An error ends the recognition at once, with why; one after the mic button's stop that only says it ended is the stop's end.
    recognition.onerror = (event) => {
      if (current()) {
        this.note(`err:${event.error}`);
        const quiet = this.#stopped && (event.error === 'aborted' || event.error === 'no-speech');
        const cause = `error:${event.error}`;
        // The microphone held open stopped giving sound, as the log shows on iPhone: the next dictation opens a new one.
        const heldStopped = event.error === 'audio-capture' && this.#held !== 'none' && this.deps.microphone != null;
        const said = heldStopped ? MIC_STOPPED : dictationError(event.error);

        if (heldStopped) this.deps.microphone!.drop('audio-capture');
        // Where the page relistens, no speech after words is a pause: its end, as the browser's, leaves a hold held, so its release still sends.
        const pause = event.error === 'no-speech' && this.deps.restarts?.relisten === true;

        if (quiet) {
          this.#end(true, 'stop');
        } else if (pause) {
          if (!this.#relisten(Class, cause, RELISTEN_FAILED)) {
            this.#end(true, this.#heard ? 'browser-end' : cause, this.#heard ? PAUSE_STOP : said);
          }
        } else if (!(event.error === 'network' && this.#resume(Class, cause, said))) {
          this.#end(true, cause, said);
        }
      }
    };
    recognition.onend = () => {
      if (!current()) {
        return;
      }

      this.note('onend');

      if (this.#stopped) {
        this.#end(true, 'stop');
      } else {
        const now = this.#now();
        const sinceHeard = now - (this.#lastResultAt ?? this.#startedAt);
        const relisten = this.deps.restarts?.relisten === true;
        // Where the page relistens, the end that stops dictation follows recognitions in a row that heard nothing: a pause.
        const said = relisten ? PAUSE_STOP : browserEnd(now - this.#startedAt, sinceHeard);

        // Only an end mid-speech is a dropped service; one after a pause, or before any words, is the browser's choice to stop listening, which
        // Android makes after a short silence.
        if (relisten ? !this.#relisten(Class, 'browser-end', RELISTEN_FAILED) : this.#lastResultAt === null || sinceHeard >= PAUSE_MS || !this.#resume(Class, 'browser-end', said)) {
          this.#end(true, 'browser-end', said);
        }
      }
    };
    this.#recognition = recognition;

    try {
      recognition.start();
    } catch (error) {
      if (going === null) {
        this.#end(false, 'start-failed', `Dictation did not start: ${(error as Error).message}`);
      } else {
        this.#end(false, going.stopped.cause, going.failed, going.stopped);
      }

      return;
    }

    this.#recAgeMs = recognition.ageMs ?? null;

    if (current() && !shown) {
      shown = true;
      this.#set('starting');
    }

    if (going !== null) {
      this.deps.continued?.(going.ended);
      // The dictation's no-result wait, if it heard nothing yet, goes on.
      return;
    }

    // A recognition can listen and hear nothing, giving no error, so a silent dictation says so while it goes on.
    clearTimeout(this.#noResultTimer);
    this.#noResultTimer = setTimeout(() => {
      if (this.#recognition !== null && !this.#stopped && !this.#heard) {
        this.#events.noResult = this.#now() - this.#startedAt;
        this.note('no-result');
        this.deps.unheard?.(NO_RESULT);
        this.deps.problem?.('no-result', this.trace());
      }
    }, NO_RESULT_MS);
  }

  /**
   * The mic button's stop: the words still being heard are finished and added. A browser that has not ended the recognition after
   * {@link STOP_WAIT_MS} has its words that may still change added as they are, so they do not stay dimmed. One still waiting for the held
   * stream ends at once.
   */
  stop(): void {
    const recognition = this.#recognition;

    if (this.#unstick()) {
      return;
    }

    if (recognition === null && this.#opening !== null) {
      this.#close(true, 'stop');
    } else if (recognition !== null) {
      this.note('stop');
      this.#stopped = true;
      this.#set('off');

      // A browser that throws on stop ends the recognition at once, its words kept.
      try {
        recognition.stop();
      } catch {
        this.note('stop-threw');
        this.#close(true, 'stop-failed');
        return;
      }

      clearTimeout(this.#stopping);
      this.#stopping = setTimeout(() => this.#recognition === recognition && (this.note('stop-wait'), this.#close(true, 'stop-wait')), STOP_WAIT_MS);
    }
  }

  /** A mic that shows on with nothing running, which no tap could turn off, ends as `stuck`, saying so in the log; true if it was stuck. */
  #unstick(): boolean {
    if (this.running || this.deps.state() === 'off') {
      return false;
    }

    this.note('stuck');
    this.deps.problem?.('stuck', this.trace());
    this.#end(true, 'stuck', STUCK_STOP);
    return true;
  }

  /**
   * Stops at once, its words that may still change added as they are, as before another dictation starts; `cause` names the page's action for
   * the log, and `said`, for an end the operator did not ask for, says why.
   */
  finish(cause: string, said: string | null = null): void {
    if (this.running) this.note(`finish:${cause}`);
    this.#close(true, cause, said);
  }

  /** Stops at once and adds nothing more, as on Send, when the words were taken already or the page closes; `cause` names why for the log. */
  abort(cause: string): void {
    if (this.running) this.note(`abort:${cause}`);
    this.#close(false, cause);
  }

  /**
   * Goes on with the dictation in a new recognition after one the service dropped, unless the mic button stopped it or restarts or
   * {@link MAX_RESUMES} forbid it.
   */
  #resume(Class: RecognitionClass, cause: string, said: string): boolean {
    if (this.#stopped || this.deps.restarts?.resume !== true || this.#failing >= MAX_RESUMES) {
      return false;
    }

    this.#goOn(Class, cause, 'resume', said);
    return true;
  }

  /**
   * Goes on with the dictation in a new recognition after the browser ended one, or heard no speech, while the mic is still on, quietly, unless
   * the mic button stopped it or restarts or {@link MAX_RESUMES} forbid it; `failed` is said if it does not start. A hold's release stops the
   * dictation first, so it never relistens.
   */
  #relisten(Class: RecognitionClass, cause: string, failed: string): boolean {
    if (this.#stopped || this.deps.restarts?.relisten !== true || this.#failing >= MAX_RESUMES) {
      return false;
    }

    this.#goOn(Class, cause, 'relisten', failed);
    return true;
  }

  /**
   * Ends the current recognition for `cause`, its words that may still change added as they are, and starts a new one for the dictation, which
   * says `failed` if it does not start. A relisten counts as a rollover in the log, and toward {@link MAX_RESUMES} as a resume does.
   */
  #goOn(Class: RecognitionClass, cause: string, kind: 'rollover' | 'resume' | 'relisten', failed: string): void {
    const recognition = this.#recognition!;
    const words = this.#live;
    const stopped = this.#record(cause, false);
    const resumed = kind === 'resume';

    if (resumed) {
      this.#resumes++;
    } else {
      this.#rollovers++;
    }

    if (kind !== 'rollover') {
      this.#failing++;
    }

    const ended = this.#record(cause, resumed);

    this.#live = '';
    this.note(`go-on:${kind}`);

    if (words !== '') {
      this.#check('final', words);
      this.deps.final(words);
    }

    this.deps.interim('');

    // The page ended the dictation meanwhile, or the mic button stopped it.
    if (this.#recognition !== recognition) {
      return;
    }

    if (this.#stopped) {
      this.#close(true, 'stop');
      return;
    }

    this.#recognition = null;
    recognition.abort();
    this.#listen(Class, { ended, stopped, failed });
  }

  #record(cause: string, resumed: boolean): DictationEnd {
    const now = this.#now();

    return {
      cause,
      resumed,
      ms: now - this.#startedAt,
      sinceResultMs: this.#lastResultAt === null ? null : now - this.#lastResultAt,
      results: this.#results,
      finals: this.#finals,
      rollovers: this.#rollovers,
      resumes: this.#resumes,
      startEventMs: this.#events.start,
      audioStartMs: this.#events.audio,
      soundStartMs: this.#events.sound,
      noResultMs: this.#events.noResult,
      held: this.#held,
      heldAgeMs: this.#heldAgeMs,
      recAgeMs: this.#recAgeMs,
      notable: false,
      trace: '',
    };
  }

  /** Notes in the trace, without the words, final words that repeat those given before in the dictation (`final`), or the last (`live`). */
  #check(kind: 'final' | 'live', words: string): void {
    const said = plain(words);
    const earlier = kind === 'live' ? this.#given.slice(-1) : this.#given;

    if (earlier.some((one) => repeats(one, said))) {
      this.#dup = true;
      this.note(`dup:${kind} len=${said.length}`);
    }

    this.#given.push(said);
  }

  #now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  #close(keep: boolean, cause: string, said: string | null = null): void {
    const recognition = this.#recognition;

    if (recognition !== null || this.#opening !== null) {
      this.#end(keep, cause, said);
      recognition?.abort();
    }
  }

  /**
   * Ends the current recognition for `cause`; with `keep`, its words that may still change are added as they are, as when the browser ends it
   * before they are final, and with `error`, says why it stopped; `end` is the end it gives, by default the current recognition's.
   */
  #end(keep: boolean, cause: string, error: string | null = null, end = this.#record(cause, false)): void {
    const words = this.#live;

    this.#ends++;

    clearTimeout(this.#stopping);
    clearTimeout(this.#noResultTimer);
    this.#recognition = null;
    this.#opening = null;
    this.#live = '';
    this.#stopped = false;

    if (this.#took) {
      this.#took = false;
      this.deps.microphone?.done();
    }

    if (keep && words !== '') {
      this.#check('live', words);
      this.deps.final(words);
    }

    this.deps.interim('');
    this.#set('off');

    if (error !== null) {
      this.note('said');
      this.deps.failed(error);
    }

    const notable = error !== null || this.#dup || ['stop-wait', 'start-failed', 'stop-failed', 'stuck'].includes(cause);

    this.note(`end:${cause}`);
    this.deps.ended?.({ ...end, notable, trace: notable ? this.trace() : '' });
  }
}
