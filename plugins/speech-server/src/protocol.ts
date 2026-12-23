// The page module's calls to the server module, one at a time for each dictation (server.ts, page.ts).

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
}

/** What a dictation heard: the words of every closed segment, which will not change, then the open one's, which may; or, with none kept, why not. */
export type Answer = Heard | { readonly error: string };

export interface Heard {
  readonly closed: readonly string[];
  readonly open: string;
  /** The server gave its last words. */
  readonly done: boolean;
  /** Why the dictation cannot go on. */
  readonly error?: string;
}
