// The page module's calls to the server module, one at a time for each dictation (runs.ts, places.ts): `step`, and `cancel` with `{run, why?}`.

/** The rate of the audio, mono, 16-bit. */
export const RATE = 16_000;

/** `step`: audio for a dictation, and what it heard so far. */
export interface Step {
  /** The dictation, an ID its press made. */
  readonly run: string;
  /** Counts the dictation's steps from 0; a step sent again keeps its number. */
  readonly seq: number;
  /** The audio since the last step: 16-bit little-endian PCM in base64, '' for none. */
  readonly audio: string;
  /** No more audio comes: the answer waits for the last words. */
  readonly end: boolean;
  /** The language to recognize, as `navigator.language`. */
  readonly language?: string;
}

/**
 * What a dictation heard, or why the server module knows none: it lacks an address or a key (`unset`), nothing answers there (`down`), or it does not hold the dictation, as after a
 * restart (`lost`).
 */
export type Answer = Heard | { readonly error: string; readonly why: 'unset' | 'down' | 'lost' };

export interface Heard {
  /** Each phrase that will not change, then the words that may. */
  readonly closed: readonly string[];
  readonly open: string;
  /** The server gave its last words. */
  readonly done: boolean;
  /** Why the dictation cannot go on. */
  readonly error?: string;
}
