// One dictation through a plugin's server module: the microphone's audio goes there in steps, one at a time, each answered with
// the words heard so far. A step that gets no answer is sent again as it was, so a dropped connection loses and repeats nothing; the audio
// meanwhile waits for the next steps. Where the server module lost the dictation, as when Volant Code restarted, it goes on in a new one, and ends
// as failed, so that nothing is sent before the operator reads it: audio the lost one had taken may never have become words.
import type { DictationEvents, DictationRun, DictationStop } from '../../web/src/plugins/dictationProvider.js';
import type { Capture, CaptureEvents } from './capture.js';
import { RATE } from './protocol.js';
import type { Answer, Step } from './protocol.js';

/** The least audio a step waits for, 200 ms, and the most it takes, 10 s, so one after a long wait still fits a request. */
export const STEP_SAMPLES = RATE / 5;
export const STEP_MAX_SAMPLES = RATE * 10;
/** How long one try of a step may take, and how soon the next follows one that failed. */
export const TRY_MS = 6_000;
export const RESEND_MS = 500;
/** How long the connection may stay down, the microphone still on, before the dictation fails. */
export const GIVE_UP_MS = 45_000;
/** How long the last words may take after a stop. */
export const LAST_WORDS_MS = 10_000;
/** How long the microphone stays on with no words heard. */
export const QUIET_MS = 10 * 60_000;

export const NO_ANSWER = 'Dictation stopped: Volant Code did not answer. The last words may be missing.';
export const noLastWords = (name: string): string => `Dictation stopped: ${name} did not finish in time. The last words may be missing.`;
export const CUT = 'Volant Code restarted during dictation, so a word may be missing. Check the text, then send the message.';
/** How much of the start may be pure silence before the page says so: a microphone that hears a room gives some noise, but noise suppression may take all of it. */
export const SILENT_SAMPLES = RATE * 3;
export const SILENT = 'No sound from the microphone yet.';
export const QUIET = 'Dictation stopped: no words were heard for 10 minutes.';

export interface SpeechPorts {
  /** What the messages call the recognizer, such as `the speech server`. */
  readonly name: string;
  /** The language to recognize, as `navigator.language`. */
  readonly language: string;
  /** Sends a step; rejects when no answer came. */
  step(step: Step): Promise<Answer>;
  /** Drops a dictation on the server, with why it failed for the server log; no answer matters. */
  cancel(run: string, why?: string): void;
  capture(events: CaptureEvents): Capture;
  now(): number;
  /** An ID no other dictation has. */
  newId(): string;
}

export class SpeechRun implements DictationRun {
  #run: string;
  #capture: Capture | null = null;
  /** The audio since the last step. */
  #frames: Int16Array[] = [];
  #samples = 0;
  #seq = 0;
  #sending = false;
  #stoppedAt: number | null = null;
  #over = false;
  /** How many phrases of this server run the page was given, and the words after them. */
  #given = 0;
  #open = '';
  /** The samples of pure silence since the start; null once the microphone gave a sound or the page said it gives none. */
  #silent: number | null = 0;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #quiet: ReturnType<typeof setTimeout> | undefined;
  /** For the server log. */
  readonly #counts = { resent: 0, restarted: 0, interrupted: 0, slowestMs: 0 };

  constructor(
    private readonly ports: SpeechPorts,
    private readonly events: DictationEvents,
  ) {
    this.#run = ports.newId();
  }

  /** Opens the microphone, and the connection with the first step, so a server that does not answer says so at once. */
  start(): void {
    const capture = this.ports.capture({
      started: () => void (this.#over || this.events.listening()),
      interrupted: () => void this.#counts.interrupted++,
      frame: (samples) => {
        this.#listen(samples);
        this.#frames.push(samples);
        this.#samples += samples.length;
        this.#pump();
      },
      failed: (cause, said) => this.#fail(cause, said),
    });

    if (this.#over) {
      capture.stop();
      return;
    }

    this.#capture = capture;
    this.#heard();
    void this.#send();
  }

  stop(): void {
    if (this.#over || this.#stoppedAt !== null) return;

    this.#stoppedAt = this.ports.now();
    this.#capture?.stop();
    this.#deadline = setTimeout(() => this.#fail('error:last-words', noLastWords(this.ports.name)), LAST_WORDS_MS);
    this.#pump();
  }

  cancel(): void {
    if (this.#close()) this.ports.cancel(this.#run);
  }

  #listen(samples: Int16Array): void {
    if (this.#silent === null) return;
    this.#silent = samples.some((one) => one !== 0) ? null : this.#silent + samples.length;

    if (this.#silent !== null && this.#silent >= SILENT_SAMPLES) {
      this.#silent = null;
      this.events.notice(SILENT);
    }
  }

  /** Sends the next step once the last was answered and there is enough audio, or none more to come. */
  #pump(): void {
    if (!this.#over && !this.#sending && (this.#stoppedAt !== null || this.#samples >= STEP_SAMPLES)) void this.#send();
  }

  async #send(): Promise<void> {
    const audio = this.#take();
    const end = this.#stoppedAt !== null && this.#samples === 0;
    let step: Step = { run: this.#run, seq: this.#seq++, audio, end, language: this.ports.language };
    const from = this.ports.now();
    const late = setTimeout(() => this.#fail('error:no-answer', NO_ANSWER), GIVE_UP_MS);
    let heard: Exclude<Answer, { why: unknown }> | null = null;

    this.#sending = true;

    while (heard === null && !this.#over) {
      const answer = await this.#try(step);

      if (this.#over) break;

      if (answer === null) {
        this.#counts.resent++;
        await new Promise((resolve) => setTimeout(resolve, RESEND_MS));
      } else if (!('why' in answer)) {
        heard = answer;
      } else if (answer.why === 'lost') {
        // The words heard stay, and the same audio starts a new run.
        this.#counts.restarted++;
        if (this.#open !== '') this.events.final(this.#open);
        this.events.interim('');
        this.#open = '';
        this.#given = 0;
        this.#run = this.ports.newId();
        this.#seq = 1;
        step = { ...step, run: this.#run, seq: 0 };
      } else {
        this.#fail(`error:${answer.why}`, answer.error);
      }
    }

    clearTimeout(late);
    this.#sending = false;
    if (heard === null || this.#over) return;

    this.#counts.slowestMs = Math.max(this.#counts.slowestMs, Math.round(this.ports.now() - from));
    this.#show(heard);
    this.#pump();
  }

  /** One try of a step: its answer, or null when none came in time. The same step sent again is answered as the first was. */
  async #try(step: Step): Promise<Answer | null> {
    let late: ReturnType<typeof setTimeout> | undefined;

    try {
      return await Promise.race([this.ports.step(step), new Promise<null>((resolve) => (late = setTimeout(() => resolve(null), TRY_MS)))]);
    } catch {
      return null;
    } finally {
      clearTimeout(late);
    }
  }

  /** Takes the oldest audio waiting, up to a step's most, as base64 of its little-endian bytes, as every browser's typed arrays hold them. */
  #take(): string {
    let binary = '';
    let samples = 0;

    while (this.#frames.length > 0 && samples < STEP_MAX_SAMPLES) {
      const frame = this.#frames.shift()!;

      samples += frame.length;
      binary += String.fromCharCode(...new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength));
    }

    this.#samples -= samples;
    return btoa(binary);
  }

  #show({ closed, open, done, error }: Exclude<Answer, { why: unknown }>): void {
    if (closed.length > this.#given || open !== this.#open) this.#heard();

    for (const words of closed.slice(this.#given)) {
      this.#given++;
      this.events.final(words);
      if (this.#over) return;
    }

    this.#open = open;
    this.events.interim(open);
    if (this.#over) return;

    if (error !== undefined) this.#fail('error:recognizer', error);
    else if (done && this.#counts.restarted > 0) this.#fail('restarted', CUT);
    else if (done && this.#close()) this.events.ended({ reason: 'stopped' });
  }

  /** Words came, or it started: the wait for more starts again. */
  #heard(): void {
    clearTimeout(this.#quiet);
    this.#quiet = setTimeout(() => this.#fail('quiet', QUIET, 'paused'), QUIET_MS);
  }

  #fail(cause: string, error: string, reason: DictationStop['reason'] = 'failed'): void {
    if (!this.#close()) return;

    const { resent, restarted, interrupted, slowestMs } = this.#counts;

    this.ports.cancel(this.#run, `Dictation ended: ${cause}: ${error} steps=${this.#seq} resent=${resent} restarted=${restarted} interrupted=${interrupted} slowest=${slowestMs}ms`);
    this.events.ended({ reason, error });
  }

  /** Lets go of the microphone; false when it did before. */
  #close(): boolean {
    if (this.#over) return false;

    this.#over = true;
    clearTimeout(this.#deadline);
    clearTimeout(this.#quiet);
    this.#capture?.stop();
    this.#frames = [];
    return true;
  }
}
