// Dictation on iOS, where every browser is WebKit: after the first recognition that was stopped, later ones open the mic and hear nothing
// until the phone rests for about a minute or the app is force-quit (WebKit bug 321436). Reports there found that opening the mic with
// getUserMedia first, abort() for stop(), a new recognition each time, continuous=false alone and waiting 10 seconds do not help; the one
// recipe reported to work, by two people on iOS 27 in Safari and an installed web app, is: speech synthesis plays an utterance, the recognition
// starts right after its end with continuous=false, and the page never ends a recognition with stop() or abort(), so each ends on its own.
// The page's only sound is the alert sound, so the utterance here is silent (volume 0); whether a silent one works as well is what the
// `prime=` field of the server log's `Dictation ended:` line shows.
import type { Recognition } from './dictation.js';

/** The part of `speechSynthesis` the page uses. */
export interface Synthesis {
  speak(utterance: Utterance): void;
  cancel(): void;
}

/** The part of a `SpeechSynthesisUtterance` the page uses. */
export interface Utterance {
  volume: number;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}

export type UtteranceClass = new (text: string) => Utterance;

/** The utterance played before each recognition, silently. */
export const PRIME_TEXT = 'Listening';

/** How long the utterance has to end before the recognition starts anyway. */
export const PRIME_MS = 3_000;

/**
 * How long a start waits for a recognition the page let go of to end on its own: one that hears words ends at the next pause, and one that hears
 * nothing may never end. A start that waits longer does not start, and the next start cuts that recognition with abort(), since cutting one
 * is reported to leave later ones hearing nothing.
 */
export const DRAIN_MS = 4_000;

/** How long a start waits for a recognition it cut to end; a later start takes one cut this long ago as ended. */
export const CUT_MS = 1_000;

/**
 * What the page did before a recognition started, for the log: `prime` is `spoke` with `primeMs` how long the utterance took to end,
 * `error:<code>` for an utterance that failed, `timeout` for one that did not end in {@link PRIME_MS}, `none` without speech synthesis, or
 * `cancelled` for a dictation stopped before its recognition started, or `busy` for one that did not start since an earlier recognition did
 * not end in {@link DRAIN_MS}; `waitedMs` is how long the start waited for an earlier recognition to
 * end, null with none running; `sinceCutMs` is how long before the start the page last cut a recognition, null if it never did.
 */
export interface IosStart {
  readonly prime: string;
  readonly primeMs: number | null;
  readonly waitedMs: number | null;
  readonly sinceCutMs: number | null;
}

/** Whether a browser runs on iOS or iPadOS, where every browser is WebKit; an iPad's Safari gives a Mac's user agent, with touch. */
export function isIosWebKit(userAgent: string, maxTouchPoints = 0): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/**
 * The page's recognitions on iOS, for all its mics: each runs until it ends on its own, and a new one starts after the silent utterance, once
 * every earlier one ended.
 */
export class IosSpeech {
  readonly #running = new Set<Recognition>();
  /** Running recognitions a start already waited for in vain, which the next start cuts. */
  readonly #outlived = new Set<Recognition>();
  /** Recognitions cut, and when, until they end. */
  readonly #cut = new Map<Recognition, number>();
  #drained: (() => void) | null = null;
  #cutAt: number | null = null;

  constructor(
    private readonly synthesis: Synthesis | null,
    private readonly Utterance: UtteranceClass | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** A recognition started; it runs until {@link ended}. */
  started(recognition: Recognition): void {
    this.#running.add(recognition);
  }

  ended(recognition: Recognition): void {
    this.#outlived.delete(recognition);
    this.#cut.delete(recognition);

    if (this.#running.delete(recognition) && this.#running.size === 0) {
      this.#drained?.();
    }
  }

  /** How long since the page last cut a recognition; null if it never did. */
  sinceCut(): number | null {
    return this.#cutAt === null ? null : this.now() - this.#cutAt;
  }

  /**
   * Waits for every running recognition to end, then plays the silent utterance and calls `ready` at its end; calls `busy` instead when one
   * does not end in {@link DRAIN_MS}, or one it cut in {@link CUT_MS}. First it cuts those an earlier start waited for in vain, and forgets
   * those cut {@link CUT_MS} ago or more. Gives a cancel, after which it calls nothing.
   */
  prepare(ready: (start: IosStart) => void, busy: (start: IosStart) => void): () => void {
    const from = this.now();
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let utterance: Utterance | null = null;
    let waitedMs: number | null = null;

    const give = (to: (start: IosStart) => void, prime: string, primeMs: number | null = null): void => {
      if (done) {
        return;
      }

      done = true;
      clearTimeout(timer);
      this.#drained = null;

      if (utterance !== null) {
        utterance.onend = null;
        utterance.onerror = null;
      }

      to({ prime, primeMs, waitedMs, sinceCutMs: this.sinceCut() });
    };
    const prime = (): void => {
      this.#drained = null;
      clearTimeout(timer);

      if (this.synthesis === null || this.Utterance === null) {
        give(ready, 'none');
        return;
      }

      const at = this.now();
      const synthesis = this.synthesis;

      utterance = new this.Utterance(PRIME_TEXT);
      utterance.volume = 0;
      utterance.onend = () => give(ready, 'spoke', this.now() - at);
      utterance.onerror = (event) => give(ready, `error:${event.error}`, this.now() - at);
      timer = setTimeout(() => {
        give(ready, 'timeout', this.now() - at);
        synthesis.cancel();
      }, PRIME_MS);
      synthesis.speak(utterance);
    };

    for (const [recognition, at] of [...this.#cut]) {
      if (this.now() - at >= CUT_MS) {
        this.#cut.delete(recognition);
        this.#running.delete(recognition);
      }
    }

    for (const recognition of [...this.#outlived]) {
      this.#outlived.delete(recognition);
      this.#cutAt = this.now();
      this.#cut.set(recognition, this.#cutAt);
      recognition.abort();
    }

    if (this.#running.size === 0) {
      prime();
    } else {
      this.#drained = () => {
        if (!done) {
          waitedMs = this.now() - from;
          prime();
        }
      };
      // Only cut ones left: a shorter wait.
      const onlyCut = [...this.#running].every((one) => this.#cut.has(one));

      timer = setTimeout(
        () => {
          waitedMs = this.now() - from;

          for (const recognition of this.#running) if (!this.#cut.has(recognition)) this.#outlived.add(recognition);
          give(busy, 'busy');
        },
        onlyCut ? CUT_MS : DRAIN_MS,
      );
    }

    return () => {
      if (done) {
        return;
      }

      done = true;
      clearTimeout(timer);
      this.#drained = null;

      if (utterance !== null) {
        utterance.onend = null;
        utterance.onerror = null;
        this.synthesis?.cancel();
      }
    };
  }
}

/** The page's iOS recognitions, on iOS or iPadOS WebKit only. */
export function iosSpeech(browser: { userAgent: string; maxTouchPoints?: number }, scope: object = globalThis): IosSpeech | undefined {
  if (!isIosWebKit(browser.userAgent, browser.maxTouchPoints)) {
    return undefined;
  }

  const found = scope as { speechSynthesis?: Synthesis; SpeechSynthesisUtterance?: UtteranceClass };

  return new IosSpeech(found.speechSynthesis ?? null, typeof found.SpeechSynthesisUtterance === 'function' ? found.SpeechSynthesisUtterance : null);
}
