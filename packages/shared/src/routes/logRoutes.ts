// The server log's page routes: a fixed log's tail, read by the page's sign-in alone, with no page key; and the lines the page writes to the
// server log: each dictation end, each release of the microphone stream it holds open, and each error the page did not catch.
import { COMMAND_MS, PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, stringSchema, textUpTo } from './schema.js';
import type { Schema } from './schema.js';

export const SERVER_LOG_LINES = 500;

export const SERVER_LOG_MAX_LINES = 20_000;

/**
 * A log tail: `file` names the file read (its inode and birth time), so a reader can tell a rotated or replaced file, and `size` its length
 * then, so it can tell a truncated one.
 */
export type LogTail = { text: string; more: boolean; limited: boolean; missing: boolean; file: string; size: number };

/** The logs the page can read: the server's and the terminal holder's. */
export const LOG_NAMES = ['server', 'holder'] as const;

export type LogName = (typeof LOG_NAMES)[number];

/** `?lines=<1 to 20,000>&log=<server|holder>`, each optional: 500 lines of the server log when left out. */
const tailQuery: Schema<{ lines: number; name: LogName }> = {
  parse: (value) => {
    const query = isObject(value) ? value : {};
    const given = query['lines'];
    const lines = given === undefined ? SERVER_LOG_LINES : Number(given);
    const name = query['log'] ?? 'server';

    if ((given !== undefined && !(typeof given === 'string' && /^[1-9]\d*$/.test(given))) || !Number.isSafeInteger(lines) || lines > SERVER_LOG_MAX_LINES) {
      return { error: `Choose 1 to ${SERVER_LOG_MAX_LINES} lines.` };
    }

    return LOG_NAMES.some((one) => one === name) ? { value: { lines, name: name as LogName } } : { error: 'Choose the server or terminal host log.' };
  },
};

/** The newest `lines` lines of the server's or the terminal holder's log, never cached; 500 when the log cannot be read. */
export const SERVER_LOG: Route<{ lines: number; name: LogName }, LogTail> = {
  method: 'GET',
  path: '/v1/page/server-log',
  input: tailQuery,
  response: objectOf<LogTail>({
    text: stringSchema,
    more: booleanSchema,
    limited: booleanSchema,
    missing: booleanSchema,
    file: stringSchema,
    size: numberSchema,
  }),
  access: { localOnly: false, scope: 'none' },
  timeoutMs: READ_MS,
};

/** The page's mics: the composer's, a question card's and the hold-to-talk button. */
export const DICTATION_MICS = ['composer', 'card', 'hold'] as const;

/** How a dictation had the held microphone stream. */
export const HELD_USES = ['reused', 'opened', 'none'] as const;

/** The longest browser name and version the log takes. */
export const DICTATION_BROWSER_CHARS = 120;

/** How a dictation ended on the page, without its words, for the server log. */
export type DictationEndLine = {
  mic: (typeof DICTATION_MICS)[number];
  /**
   * `error:<the browser's code>`, `browser-end` for an end the browser chose, `rollover` for one the page ended at a pause to start another, or
   * the page's action, such as `stop` or `hidden`.
   */
  cause: string;
  /** Whether a new recognition resumed the dictation after this one dropped; left out by a page from before resumes. */
  resumed?: boolean;
  /** How long it ran, and how long since its last result, null with none, in milliseconds; and how many results it gave. */
  ms: number;
  sinceResultMs: number | null;
  results: number;
  /**
   * How many of the results were final, and how many rollovers and resumes the dictation had so far, this one's included; left out by a page
   * from before they were logged.
   */
  finals?: number;
  rollovers?: number;
  resumes?: number;
  /**
   * How long after its start the browser said it started, opened the mic (`audiostart`) and heard sound (`soundstart`), and the page said it
   * heard no words yet, each null where it did not; left out by a page from before they were logged.
   */
  startEventMs?: number | null;
  audioStartMs?: number | null;
  soundStartMs?: number | null;
  noResultMs?: number | null;
  /**
   * How the dictation had the microphone stream the page holds open on iPhone and iPad: `reused` one already open, `opened` a new one, `none`
   * where the page holds none; and how old the stream was when the recognition started, null where none was open. Left out by a page from
   * before the stream was held.
   */
  held?: (typeof HELD_USES)[number];
  heldAgeMs?: number | null;
  /**
   * How long the recognition the page keeps running between dictations on iPhone and iPad had run when this one's started: 0 for a new one,
   * null where the page keeps none. Left out by a page from before it kept one.
   */
  recAgeMs?: number | null;
  /**
   * For a hold-to-talk press that ended its dictation without a release that sends (a slide-off cancel, or the browser taking the touch): how
   * long the finger was down, how far it moved from where it pressed and how far it was from the button's edge, 0 on the button, in pixels.
   */
  pressMs?: number;
  movedPx?: number;
  offPx?: number;
  /**
   * Whether the end is one to diagnose (it said why dictation stopped, a duplicate check fired, or the browser did not end a stopped
   * recognition or start one), and then the dictation's trace of events, without words; left out by a page from before traces.
   */
  notable?: boolean;
  trace?: string;
  /** The browser's brand and version, as `Chrome 131`, or its user agent. */
  browser: string;
  /** At the end: `navigator.onLine`, whether the page was visible and focused, whether it ran as the installed app, and the connection's state. */
  online: boolean;
  visible: boolean;
  focused: boolean;
  installed: boolean;
  connection: string;
  /** How long after the end the page sent the line, as when it waited for the connection. */
  lateMs: number;
};

/** A whole number of milliseconds, from 0 to a day. */
const msSchema: Schema<number> = { parse: (value) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 86_400_000 ? { value: value as number } : { error: 'Expected milliseconds.' }) };
/** A whole number of pixels, from 0 to 100,000. */
const pxSchema: Schema<number> = { parse: (value) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 100_000 ? { value: value as number } : { error: 'Expected pixels.' }) };
/** A whole number from 0 to 100,000. */
const countSchema: Schema<number> = { parse: (value) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 100_000 ? { value: value as number } : { error: 'Expected a count.' }) };
/** The longest dictation trace the log takes. */
export const DICTATION_TRACE_CHARS = 2_000;

/** A dictation's trace: printable characters and `…`, without line breaks or quotes. */
const traceSchema: Schema<string> = {
  parse: (value) => (typeof value === 'string' && value.length <= DICTATION_TRACE_CHARS && /^[ !#-~…]*$/.test(value) ? { value } : { error: 'Expected a dictation trace.' }),
};

/** A short word or code, as a cause or a connection state. */
const codeSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9:-]{0,39}$/.test(value) ? { value } : { error: 'Expected a short code.' }) };

/** Writes one line to the server log for a dictation that ended on the page; `logged` false when the page sent too many lately. */
export const DICTATION_END: Route<DictationEndLine, { logged: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-dictation-end`,
  input: expecting(
    'Expected {pageKey, mic, cause, ms, sinceResultMs, results, browser, online, visible, focused, installed, connection, lateMs}.',
    objectOf<DictationEndLine>({
      mic: oneOf(...DICTATION_MICS),
      cause: codeSchema,
      ms: msSchema,
      sinceResultMs: nullOr(msSchema),
      resumed: absentOr(booleanSchema),
      results: countSchema,
      finals: absentOr(countSchema),
      rollovers: absentOr(countSchema),
      resumes: absentOr(countSchema),
      startEventMs: absentOr(nullOr(msSchema)),
      audioStartMs: absentOr(nullOr(msSchema)),
      soundStartMs: absentOr(nullOr(msSchema)),
      noResultMs: absentOr(nullOr(msSchema)),
      held: absentOr(oneOf(...HELD_USES)),
      heldAgeMs: absentOr(nullOr(msSchema)),
      recAgeMs: absentOr(nullOr(msSchema)),
      pressMs: absentOr(msSchema),
      movedPx: absentOr(pxSchema),
      offPx: absentOr(pxSchema),
      notable: absentOr(booleanSchema),
      trace: absentOr(traceSchema),
      browser: textUpTo(DICTATION_BROWSER_CHARS),
      online: booleanSchema,
      visible: booleanSchema,
      focused: booleanSchema,
      installed: booleanSchema,
      connection: codeSchema,
      lateMs: msSchema,
    }),
  ),
  response: objectOf<{ logged: boolean }>({ logged: booleanSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/**
 * Something went wrong with a mic that ended no recognition, without words: `stuck` when the mic showed on with nothing running, `lost-release`
 * when a press came while one whose release never came was still held, `no-result` when the page said no words were heard yet; with the
 * dictation's trace. Also a tap on the composer's Send or mic that did nothing (`send-dead`, `mic-dead`, composerTaps.ts), with mic `composer`
 * and a trace of what the tap hit and why the button did not act.
 */
export type DictationProblemLine = {
  mic: (typeof DICTATION_MICS)[number];
  problem: string;
  trace: string;
  browser: string;
  installed: boolean;
  /** How long after the problem the page sent the line, as when it waited for the connection. */
  lateMs: number;
};

/** Writes one warning line to the server log for a mic's problem or a dead composer tap; `logged` false when the page sent too many lately. */
export const DICTATION_PROBLEM: Route<DictationProblemLine, { logged: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-dictation-problem`,
  input: expecting(
    'Expected {pageKey, mic, problem, trace, browser, installed, lateMs}.',
    objectOf<DictationProblemLine>({
      mic: oneOf(...DICTATION_MICS),
      problem: codeSchema,
      trace: traceSchema,
      browser: textUpTo(DICTATION_BROWSER_CHARS),
      installed: booleanSchema,
      lateMs: msSchema,
    }),
  ),
  response: objectOf<{ logged: boolean }>({ logged: booleanSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** The page released the microphone stream it held open between dictations, without words. */
export type MicReleasedLine = {
  /** `idle` after the wait without dictation, `hidden` or `pagehide` when the page was hidden, `track-ended` when the browser ended it. */
  reason: string;
  /** How long the stream was open, in milliseconds, and how many dictations took it. */
  heldMs: number;
  dictations: number;
  /** The browser's brand and version, as `Chrome 131`, or its user agent; whether it ran as the installed app. */
  browser: string;
  installed: boolean;
  /** How long after the release the page sent the line, as when it waited for the connection. */
  lateMs: number;
};

/** Writes one line to the server log for a held microphone stream the page released; `logged` false when the page sent too many lately. */
export const MIC_RELEASED: Route<MicReleasedLine, { logged: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-mic-released`,
  input: expecting(
    'Expected {pageKey, reason, heldMs, dictations, browser, installed, lateMs}.',
    objectOf<MicReleasedLine>({
      reason: codeSchema,
      heldMs: msSchema,
      dictations: countSchema,
      browser: textUpTo(DICTATION_BROWSER_CHARS),
      installed: booleanSchema,
      lateMs: msSchema,
    }),
  ),
  response: objectOf<{ logged: boolean }>({ logged: booleanSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};

/** How a page error reached the page: an exception nothing caught, or a promise rejected with no handler. */
export const PAGE_ERROR_KINDS = ['error', 'rejection'] as const;

/** How many stack frames a page error line takes. */
export const PAGE_ERROR_FRAMES = 8;

/**
 * An error the page did not catch, without its message, which can hold draft or dictated text: its kind, its name (`TypeError`, or the type of
 * a value thrown that is not an Error, as `string`), and its stack's frames, each `function@file:line:col` with the file's last path segment.
 */
export type PageErrorLine = {
  kind: (typeof PAGE_ERROR_KINDS)[number];
  name: string;
  frames: string[];
  browser: string;
  installed: boolean;
  /** How long after the error the page sent the line, as when it waited for the connection. */
  lateMs: number;
};

/** A stack frame as the page reduces it: a function name or `?`, `@`, a script or page file name and its line and column. */
export const PAGE_FRAME = /^[\w$.<>?-]{1,80}@[\w.~-]{1,76}\.(?:m?js|html?):\d{1,7}:\d{1,7}$/;

const frameSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && PAGE_FRAME.test(value) ? { value } : { error: 'Expected a stack frame.' }) };

/** Writes one error line to the server log for an error the page did not catch; `logged` false when the page sent too many lately. */
export const PAGE_ERROR: Route<PageErrorLine, { logged: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-error`,
  input: expecting(
    `Expected {pageKey, kind, name, frames (at most ${PAGE_ERROR_FRAMES}), browser, installed, lateMs}.`,
    objectOf<PageErrorLine>({
      kind: oneOf(...PAGE_ERROR_KINDS),
      name: codeSchema,
      frames: { parse: (value) => (Array.isArray(value) && value.length > PAGE_ERROR_FRAMES ? { error: 'Too many frames.' } : arrayOf(frameSchema).parse(value)) },
      browser: textUpTo(DICTATION_BROWSER_CHARS),
      installed: booleanSchema,
      lateMs: msSchema,
    }),
  ),
  response: objectOf<{ logged: boolean }>({ logged: booleanSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};
