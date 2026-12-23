// What turns speech into words for the page's mics: a plugin's page module gives one as `dictation`, and the page draws the mics, keeps their
// state and puts the words where they go (conversation/dictation.ts). One dictation runs at a time.

export interface DictationProvider {
  /** Whether this browser can dictate with it; the mics hide where it cannot. */
  available(): boolean;
  /** Its words trail the speech, so Send, a hold's release and a question card's Send stop it and wait for its last words first. */
  readonly trails?: boolean;
  /**
   * Starts a dictation, called in the press itself, so it may open the microphone. What it throws ends the dictation, saying that it did not
   * start.
   */
  start(options: DictationOptions, events: DictationEvents): DictationRun;
  /** The operator chose another provider or none: lets go of what it holds between dictations, such as an open microphone. */
  release?(): void;
}

export interface DictationOptions {
  /** The language to recognize, as `navigator.language`. */
  readonly language: string;
}

/** What a dictation tells the page. After `ended`, or the page's `cancel`, the page ignores the rest. */
export interface DictationEvents {
  /** It listens; words say so too. */
  listening(): void;
  /** The words heard that may still change, in place of those before; empty clears them. The page keeps those left when the dictation ends. */
  interim(text: string): void;
  /** Words that will not change. */
  final(text: string): void;
  /** Says something to the operator while the dictation goes on, which the server log gets with the trace. */
  notice(text: string): void;
  /** Adds an event to the trace the server log gets with an end to diagnose, without words; `diagnose` makes this dictation's end one. */
  note(code: string, diagnose?: boolean): void;
  /** It ended, once. */
  ended(end: DictationStop): void;
}

export interface DictationStop {
  /**
   * `stopped` after `stop`, its last words given; `paused` when it stopped listening by itself without a failure, so a mic still held sends on
   * its release; `failed` when it broke off.
   */
  readonly reason: 'stopped' | 'paused' | 'failed';
  /** A short code for the server log, as `error:network`. */
  readonly cause: string;
  /** Why it ended, for the operator, where they did not ask for it. */
  readonly error?: string;
}

export interface DictationRun {
  /** The operator stopped it: it gives its last words and ends by itself, within its own time limit. */
  stop(): void;
  /** Ends it at once, giving nothing more. */
  cancel(): void;
  /** What the server log says of it besides the page's own facts, as `held=reused`, without words. */
  detail?(): string;
}
