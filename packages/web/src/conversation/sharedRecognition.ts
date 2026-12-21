// One browser recognition kept running between dictations on iPhone and iPad. WebKit's recognition often hears nothing when it starts within
// about a minute of an earlier one ending (WebKit bug 321436), even with the microphone stream held open (heldMicrophone.ts), so the page
// starts one at the first dictation and keeps it until the held stream is released. Each dictation takes a lease: an object with the
// `Recognition` interface that passes on only the results of its own speech. Words heard between dictations are thrown away.
//
// The API gives no audio time, so a lease's first result is the first one no earlier dictation took that was not final at the tap: a phrase
// still being heard at the tap is kept whole, so first words spoken into it are never lost, and can carry speech from before the tap.
import { soon } from '../shell/soon.js';
import type { Recognition, RecognitionClass, RecognitionResults } from './dictation.js';

/** How long a stopped lease waits for its last phrase to be final before it ends. */
export const LEASE_STOP_MS = 1_000;

export interface SharedRecognition {
  /** The class the page's mics make their recognition with: each instance is a lease on the shared one. */
  readonly Lease: RecognitionClass;
  /** Ends the browser recognition, as when the held stream is released; the lease using it ends. */
  retire(): void;
}

export interface SharedRecognitionPorts {
  now(): number;
  /** The browser recognition ended by itself, `reason` `recognition-end` or `recognition-<error>`, after the lease using it heard of it. */
  ended(reason: string): void;
}

type Result = { readonly isFinal: boolean; readonly transcript: string };

export function sharedRecognition(Class: RecognitionClass, ports: SharedRecognitionPorts): SharedRecognition {
  let browser: Recognition | null = null;
  let startedAt = 0;
  /** Whether the browser said it started, and opened the mic. */
  let started = false;
  let audio = false;
  /** The browser recognition's results at its last event. */
  let results: Result[] = [];
  /** How many results the last lease to end could have taken: the next lease starts after them. */
  let reach = 0;
  let active: Lease | null = null;

  const finals = (): number => {
    let count = 0;

    while (count < results.length && results[count]!.isFinal) count++;
    return count;
  };

  /** Ends the browser recognition, its late events ignored; gives the lease that used it. */
  const retireBrowser = (): Lease | null => {
    const was = browser;
    const lease = active;

    browser = null;
    active = null;
    started = false;
    audio = false;
    results = [];
    reach = 0;

    if (was !== null) {
      was.onstart = was.onaudiostart = was.onsoundstart = was.onresult = was.onerror = was.onend = null;

      try {
        was.abort();
      } catch {
        // It is ended already.
      }
    }

    return lease;
  };

  const begin = (lease: Lease): void => {
    const recognition = new Class();
    const mine = (): boolean => browser === recognition;

    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lease.lang;
    recognition.onstart = () => {
      if (mine()) {
        started = true;
        active?.onstart?.();
      }
    };
    recognition.onaudiostart = () => {
      if (mine()) {
        audio = true;
        active?.onaudiostart?.();
      }
    };
    recognition.onsoundstart = () => void (mine() && active?.onsoundstart?.());
    recognition.onresult = (event) => {
      if (mine()) {
        results = Array.from(event.results, (result) => ({ isFinal: result.isFinal, transcript: result[0].transcript }));
        // A phrase an earlier lease took that WebKit withdrew is gone: a result in its place is new speech.
        reach = Math.min(reach, results.length);
        active?.heard(event.resultIndex);
      }
    };
    recognition.onerror = (event) => {
      if (mine()) {
        const lease = retireBrowser();

        lease?.failed(event.error);
        ports.ended(`recognition-${event.error}`);
      }
    };
    recognition.onend = () => {
      if (mine()) {
        retireBrowser()?.close();
        ports.ended('recognition-end');
      }
    };

    browser = recognition;
    startedAt = ports.now();

    try {
      recognition.start();
    } catch (error) {
      retireBrowser();
      throw error;
    }
  };

  class Lease implements Recognition {
    continuous = true;
    interimResults = true;
    lang = '';
    onstart: (() => void) | null = null;
    onaudiostart: (() => void) | null = null;
    onsoundstart: (() => void) | null = null;
    onresult: ((event: RecognitionResults) => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    /** How long the browser recognition had run when this lease started: 0 for one it started; null before it starts. */
    ageMs: number | null = null;
    /**
     * The first result the lease takes; whether it passed on any words; how many results from the first a stop admits, counted from the first
     * so they stay the same phrases when WebKit withdraws one before them; whether it ended.
     */
    #from = 0;
    /** The final results at the tap, which the lease never takes. */
    #finals = 0;
    #passed = false;
    #span: number | null = null;
    #ended = false;
    #wait: ReturnType<typeof setTimeout> | undefined;

    start(): void {
      if (active !== null && active !== this) active.close();

      if (browser === null) {
        this.#from = 0;
        this.#finals = 0;
        this.ageMs = 0;
        active = this;

        try {
          begin(this);
        } catch (error) {
          this.#ended = true;
          throw error;
        }

        return;
      }

      this.#finals = finals();
      this.#from = Math.max(this.#finals, reach);
      this.ageMs = ports.now() - startedAt;
      active = this;

      // The browser started already, so it sends no start events for this lease; one still starting sends them to it.
      if (started) {
        soon(() => {
          if (active === this) {
            this.onstart?.();
            if (audio) this.onaudiostart?.();
          }
        }, 'A shared recognition lease start');
      }
    }

    stop(): void {
      if (active !== this) {
        return;
      }

      // A release before any words waits for the phrase said before it; otherwise no result begun after the stop is taken.
      this.#span = this.#passed ? Math.max(0, results.length - this.#from) : 1;

      if (this.#settled()) {
        this.close();
      } else {
        this.#wait = setTimeout(() => this.close(), LEASE_STOP_MS);
      }
    }

    abort(): void {
      if (active === this) this.close();
    }

    /** The browser's results changed from `resultIndex` on. */
    heard(resultIndex: number): void {
      // A phrase an earlier lease took that WebKit withdrew is gone: a result in its place is this lease's.
      this.#from = Math.max(this.#finals, Math.min(this.#from, results.length));
      const until = Math.min(results.length, this.#until());
      const mine = results.slice(this.#from, Math.max(this.#from, until));

      if (mine.some((result) => result.transcript.trim() !== '')) {
        this.#passed = true;
      } else if (!this.#passed) {
        // Nothing heard yet, so the dictation's wait for words goes on.
        return;
      }

      this.onresult?.({ resultIndex: Math.max(0, resultIndex - this.#from), results: mine.map((result) => ({ isFinal: result.isFinal, 0: { transcript: result.transcript } })) });

      if (active === this && this.#span !== null && this.#settled()) this.close();
    }

    /** The browser recognition failed: the dictation hears why, then of its end. */
    failed(error: string): void {
      this.onerror?.({ error });
      this.close();
    }

    /** Ends the lease: the dictation hears of it in a later task, so the listeners of the event that ended it, as the page hidden, run first. */
    close(): void {
      if (this.#ended) {
        return;
      }

      this.#ended = true;
      clearTimeout(this.#wait);

      if (active === this) {
        reach = Math.max(reach, this.#taken());
        active = null;
      }

      setTimeout(() => this.onend?.(), 0);
    }

    /** The end of the results the lease may take: all of them until a stop. */
    #until(): number {
      return this.#span === null ? Infinity : this.#from + this.#span;
    }

    /** The end of the results the lease took words from, or cut off, which no later lease takes; an empty one does not count. */
    #taken(): number {
      for (let i = Math.min(results.length, this.#until()) - 1; i >= this.#from; i--) if (results[i]!.transcript.trim() !== '') return i + 1;
      return 0;
    }

    /** Whether every result a stop admits is final, and, for a release before any words, there is one. */
    #settled(): boolean {
      const admitted = results.slice(this.#from, this.#until());

      return (this.#passed || admitted.length > 0 || browser === null) && admitted.every((result) => result.isFinal);
    }
  }

  return {
    Lease,
    retire: () => retireBrowser()?.close(),
  };
}
