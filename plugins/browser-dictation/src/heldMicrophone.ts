// The microphone held open between dictations on iPhone and iPad. WebKit's recognition hears nothing in a dictation after the first while no
// microphone stream is open (WebKit bug 321436); with one `getUserMedia({ audio: true })` stream held open, a new recognition each dictation
// hears every time. The first mic tap opens the stream, and its dictation starts once the stream is live; the stream is released after
// `HELD_IDLE_MS` without dictation or when the page is hidden, and the next tap opens it again. A new recognition soon after one ended still often
// hears nothing, so dictations share one recognition (sharedRecognition.ts) that runs as long as the stream is held.
import type { RecognitionClass } from './recognition.js';
import { type SharedRecognition, sharedRecognition } from './sharedRecognition.js';

/** How long the stream stays open after a dictation ends without another starting. */
export const HELD_IDLE_MS = 300_000;

/** How a dictation had the stream: `reused` one already open, `opened` a new one, or `none` where the page holds none. */
export type HeldUse = 'reused' | 'opened' | 'none';

/** The stream for one dictation: open already, or opening, `ready` once it is live, failing as `getUserMedia` did. */
export type HeldTake = { readonly held: 'reused' } | { readonly held: 'opened'; readonly ready: Promise<void> };

export interface HeldMicrophone {
  /** A dictation starts: the stream it listens with. */
  take(): HeldTake;
  /** A dictation that took the stream ended. */
  done(): void;
  /** How long the stream has been open, in milliseconds; null while none is. */
  age(): number | null;
  /** Releases the stream for `reason`, as when the recognition lost its sound, so the next dictation opens a new one. */
  drop(reason: string): void;
  /** The class the page's mics make their recognition with, on the browser's `Class`: leases on one recognition that runs while the stream is held. */
  recognition(Class: RecognitionClass): RecognitionClass;
}

/** The part of a `MediaStream` the page uses. */
export interface HeldStream {
  getTracks(): ReadonlyArray<{ readonly readyState: string; stop(): void }>;
}

export interface HeldMicrophonePorts {
  getUserMedia(constraints: { audio: true }): Promise<HeldStream>;
  now(): number;
  /**
   * The stream was released for `reason` (`idle`, `hidden`, `pagehide`, `track-ended`, `audio-capture`, or `recognition-end` or
   * `recognition-<error>` when the shared recognition ended by itself) after `heldMs`, having served `dictations`.
   */
  released(reason: string, heldMs: number, dictations: number): void;
  readonly window: Pick<Window, 'addEventListener'>;
  readonly document: Pick<Document, 'addEventListener' | 'visibilityState'>;
}

export function heldMicrophone(ports: HeldMicrophonePorts, signal: AbortSignal, idleMs = HELD_IDLE_MS): HeldMicrophone {
  let stream: HeldStream | null = null;
  let openedAt = 0;
  let opening: Promise<void> | null = null;
  /** Counts releases, so a stream that opens after one (the page hidden, or no dictation for the idle time) is not held. */
  let generation = 0;
  /** The dictations that took the stream and have not ended. */
  let users = 0;
  /** The dictations the stream served since it was last released. */
  let dictations = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  /** The shared recognition, by the browser class it runs on. */
  const shared = new Map<RecognitionClass, SharedRecognition>();

  const stop = (one: HeldStream): void => {
    for (const track of one.getTracks()) track.stop();
  };
  const rest = (): void => {
    clearTimeout(idle);
    idle = undefined;
  };
  const release = (reason: string): void => {
    const was = stream;

    rest();
    generation++;
    opening = null;
    stream = null;

    if (was !== null) {
      stop(was);
      ports.released(reason, ports.now() - openedAt, dictations);
    }

    dictations = 0;

    for (const one of shared.values()) one.retire();
  };
  const wait = (): void => {
    rest();
    idle = setTimeout(() => release('idle'), idleMs);
  };

  ports.document.addEventListener('visibilitychange', () => ports.document.visibilityState === 'hidden' && release('hidden'), { signal });
  ports.window.addEventListener('pagehide', () => release('pagehide'), { signal });
  signal.addEventListener('abort', () => release('closed'));

  return {
    take() {
      users++;
      rest();

      if (stream !== null && stream.getTracks().some((track) => track.readyState === 'live')) {
        dictations++;
        return { held: 'reused' };
      }

      // The browser ended the stream, as when another app took the microphone.
      if (stream !== null) release('track-ended');

      dictations++;

      if (opening === null) {
        const mine = generation;

        opening = ports.getUserMedia({ audio: true }).then(
          (opened) => {
            if (mine !== generation) {
              stop(opened);
              throw new Error('the microphone was released while it opened');
            }

            opening = null;
            stream = opened;
            openedAt = ports.now();

            // Every dictation that asked for it ended while it opened: the wait started at the last one's end goes on.
            if (users === 0 && idle === undefined) wait();
          },
          (error: unknown) => {
            if (mine === generation) {
              opening = null;
              dictations = 0;
            }

            throw error;
          },
        );
      }

      return { held: 'opened', ready: opening };
    },
    done() {
      users = Math.max(0, users - 1);
      if (users === 0 && (stream !== null || opening !== null)) wait();
    },
    age: () => (stream === null ? null : ports.now() - openedAt),
    drop: (reason) => release(reason),
    recognition(Class) {
      let one = shared.get(Class);

      if (one === undefined) {
        // The recognition ended by itself: the next dictation opens a new stream and starts a new recognition.
        one = sharedRecognition(Class, { now: ports.now, ended: (reason) => release(reason) });
        shared.set(Class, one);
      }

      return one.Lease;
    },
  };
}
