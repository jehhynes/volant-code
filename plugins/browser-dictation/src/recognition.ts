// The browser's own speech recognition (the Web Speech API): Chrome, Edge and Safari have it, Firefox does not. What it is, where it works, what
// its errors say, and where each browser needs a new recognition to go on with a dictation.
import type { HeldMicrophone } from './heldMicrophone.js';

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
 * The speech recognition a dictation uses: the browser's, or null where it has none, and on iOS where the page cannot hold the microphone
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
export function microphoneError(error: unknown): string | null {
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

/** Said when a new recognition for a dictation that goes on does not start. */
export const RELISTEN_FAILED = 'Dictation stopped: the browser did not start listening again.';

/** Said when the browser stops listening after a pause. */
export const PAUSE_STOP = 'Dictation stopped: the browser stopped listening after a pause.';

/** Why dictation stopped, for an end the browser chose: after a pause, or `ms` after it started while words were still coming. */
export function browserEnd(ms: number, sinceHeardMs: number): string {
  return sinceHeardMs >= PAUSE_MS ? PAUSE_STOP : `Dictation stopped: the browser ended dictation after ${spoken(ms)}.`;
}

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
 * A result's words, trimmed, after the words `given` of the recognition's last final result where it starts with them, ignoring case. A
 * workaround for Chrome on Android: Android's recognizer can flag each growing hypothesis final, and Blink appends each as a new final result
 * holding the phrase so far, so joining the final results' words, as the W3C Web Speech API's model allows, repeats the phrase (research M194).
 * A new phrase after a pause starts afresh; a phrase said again as its own result, as "go" then "go home", loses the repeated words, so only
 * Android's recognitions take it.
 */
export function afterGiven(given: string, text: string): string {
  const words = text.trim();
  const repeats = given !== '' && words.toLowerCase().startsWith(given.toLowerCase()) && (words.length === given.length || /\s/.test(words[given.length]!));

  return repeats ? words.slice(given.length).trim() : words;
}

/** How long a recognition stopped by the mic button has to end before its live words are added and it is ended. */
export const STOP_WAIT_MS = 3_000;
