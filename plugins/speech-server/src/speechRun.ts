// One dictation through the speech server: the microphone's audio goes to the plugin's server module in steps, one at a time, each answered with
// the words heard so far. A step that gets no answer is sent again as it was, so a dropped connection loses and repeats nothing; the audio
// meanwhile waits for the next step.
import type { DictationEvents, DictationRun, DictationStop } from '../../../packages/web/src/plugins/dictationProvider.js';
import type { Capture, CaptureEvents } from './capture.js';
import { RATE } from './protocol.js';
import type { Answer, Step } from './protocol.js';

/** The least audio a step waits for, 200 ms. */
export const STEP_SAMPLES = RATE / 5;
/** How long a step, or the last words after a stop, may take before the dictation fails. */
export const GIVE_UP_MS = 10_000;
/** How soon a step that got no answer is sent again. */
export const RESEND_MS = 500;

export const NO_ANSWER = 'Dictation stopped: Volant Code did not answer. The last words may be missing.';
export const NO_LAST_WORDS = 'Dictation stopped: the speech server did not finish in time. The last words may be missing.';

export interface SpeechPorts {
  /** Sends a step; rejects when no answer came. */
  step(step: Step): Promise<Answer>;
  /** Drops the dictation on the server; no answer matters. */
  cancel(run: string): void;
  capture(events: CaptureEvents): Capture;
  now(): number;
  /** This dictation's ID, no other's. */
  readonly run: string;
}

export class SpeechRun implements DictationRun {
  #capture: Capture | null = null;
  /** The audio since the last step. */
  #frames: Int16Array[] = [];
  #samples = 0;
  #seq = 0;
  #sending = false;
  #stoppedAt: number | null = null;
  #over = false;
  /** How many closed segments the page was given. */
  #given = 0;
  #resent = 0;
  #slowestMs = 0;
  #lastWordsMs: number | null = null;
  #deadline: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly ports: SpeechPorts,
    private readonly events: DictationEvents,
  ) {}

  /** Opens the microphone, and the connection with the first step, so a server that does not answer says so at once. */
  start(): void {
    const capture = this.ports.capture({
      started: () => void (this.#over || this.events.listening()),
      frame: (samples) => {
        this.#frames.push(samples);
        this.#samples += samples.length;
        this.#pump();
      },
      failed: (cause, said) => this.#end('failed', cause, said),
    });

    if (this.#over) {
      capture.stop();
      return;
    }

    this.#capture = capture;
    void this.#send(false);
  }

  stop(): void {
    if (this.#over || this.#stoppedAt !== null) return;

    this.#stoppedAt = this.ports.now();
    this.#capture?.stop();
    this.#deadline = setTimeout(() => this.#end('failed', 'error:last-words', NO_LAST_WORDS), GIVE_UP_MS);
    this.#pump();
  }

  cancel(): void {
    if (this.#close()) this.ports.cancel(this.ports.run);
  }

  detail(): string {
    return [`steps=${this.#seq}`, `resent=${this.#resent}`, `slowest=${this.#slowestMs}ms`, ...(this.#lastWordsMs === null ? [] : [`lastWords=${this.#lastWordsMs}ms`])].join(' ');
  }

  /** Sends the next step once the last was answered and there is enough audio, or none more to come. */
  #pump(): void {
    if (!this.#over && !this.#sending && (this.#stoppedAt !== null || this.#samples >= STEP_SAMPLES)) void this.#send(this.#stoppedAt !== null);
  }

  async #send(end: boolean): Promise<void> {
    const step: Step = { run: this.ports.run, seq: this.#seq++, audio: base64(this.#frames), end };
    const from = this.ports.now();
    const late = setTimeout(() => this.#end('failed', 'error:no-answer', NO_ANSWER), GIVE_UP_MS);

    this.#frames = [];
    this.#samples = 0;
    this.#sending = true;

    let heard: Answer | null = null;

    while (heard === null && !this.#over) {
      try {
        heard = await this.ports.step(step);
      } catch {
        this.#resent++;
        await new Promise((resolve) => setTimeout(resolve, RESEND_MS));
      }
    }

    clearTimeout(late);
    this.#sending = false;
    if (heard === null || this.#over) return;

    this.#slowestMs = Math.max(this.#slowestMs, Math.round(this.ports.now() - from));
    this.#take(heard);
    this.#pump();
  }

  #take(answer: Answer): void {
    // The server kept no words of this dictation, as after a restart: those shown stay.
    if (!('closed' in answer)) {
      this.#end('failed', 'error:speech-server', answer.error);
      return;
    }

    const { closed, open, done, error } = answer;

    for (const words of closed.slice(this.#given)) {
      this.#given++;
      if (words.trim() !== '') this.events.final(words);
      if (this.#over) return;
    }

    this.events.interim(open.trim());

    if (error !== undefined) {
      this.#end('failed', 'error:speech-server', error);
    } else if (done) {
      this.#lastWordsMs = this.#stoppedAt === null ? null : Math.round(this.ports.now() - this.#stoppedAt);
      this.#end('stopped', 'stop');
    }
  }

  #end(reason: DictationStop['reason'], cause: string, error?: string): void {
    if (!this.#close()) return;
    if (reason === 'failed') this.ports.cancel(this.ports.run);
    this.events.ended({ reason, cause, ...(error === undefined ? {} : { error }) });
  }

  /** Lets go of the microphone; false when it did before. */
  #close(): boolean {
    if (this.#over) return false;

    this.#over = true;
    clearTimeout(this.#deadline);
    this.#capture?.stop();
    this.#frames = [];
    return true;
  }
}

/** Frames of 16-bit samples as base64 of their little-endian bytes, as every browser's typed arrays hold them. */
function base64(frames: readonly Int16Array[]): string {
  let binary = '';

  for (const frame of frames) binary += String.fromCharCode(...new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength));
  return btoa(binary);
}
