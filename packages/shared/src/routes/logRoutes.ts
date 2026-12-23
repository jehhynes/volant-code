// The server log's page routes: a fixed log's tail, read by the page's sign-in alone, with no page key; and the lines the page writes to the
// server log: each dictation end and problem, and each error the page did not catch.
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

/** How a dictation ended. */
export const DICTATION_REASONS = ['stopped', 'paused', 'failed'] as const;

/** The longest browser name and version the log takes. */
export const DICTATION_BROWSER_CHARS = 120;

/** How a dictation ended on the page, without its words, for the server log. */
export type DictationEndLine = {
  mic: (typeof DICTATION_MICS)[number];
  /** The dictation plugin's ID. */
  plugin: string;
  /** `stopped` by the operator or the page, `paused` when it stopped listening by itself, or `failed`. */
  reason: (typeof DICTATION_REASONS)[number];
  /** The plugin's cause, as `error:network`, or the page's action, such as `stop` or `hidden`. */
  cause: string;
  /** How long it ran, and how long since its last words, null with none, in milliseconds; and how many times it gave words that will not change. */
  ms: number;
  sinceResultMs: number | null;
  finals: number;
  /** What the plugin adds, as `held=reused`, without words. */
  detail?: string;
  /**
   * For a hold-to-talk press that ended its dictation without a release that sends (a slide-off cancel, or the browser taking the touch): how
   * long the finger was down, how far it moved from where it pressed and how far it was from the button's edge, 0 on the button, in pixels.
   */
  pressMs?: number;
  movedPx?: number;
  offPx?: number;
  /**
   * Whether the end is one to diagnose (it said why dictation stopped, repeated words, or the plugin asked), and then the dictation's trace of
   * events, without words.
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

/** The longest detail of a plugin's the log takes. */
export const DICTATION_DETAIL_CHARS = 300;

/** A dictation's trace or detail: printable characters and `…`, without line breaks or quotes. */
const printableUpTo = (chars: number): Schema<string> => ({
  parse: (value) => (typeof value === 'string' && value.length <= chars && /^[ !#-~…]*$/.test(value) ? { value } : { error: 'Expected printable text.' }),
});
const traceSchema = printableUpTo(DICTATION_TRACE_CHARS);

/** A short word or code, as a cause or a connection state. */
const codeSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9:-]{0,39}$/.test(value) ? { value } : { error: 'Expected a short code.' }) };

/** Writes one line to the server log for a dictation that ended on the page; `logged` false when the page sent too many lately. */
export const DICTATION_END: Route<DictationEndLine, { logged: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-dictation-end`,
  input: expecting(
    'Expected {pageKey, mic, plugin, reason, cause, ms, sinceResultMs, finals, browser, online, visible, focused, installed, connection, lateMs}.',
    objectOf<DictationEndLine>({
      mic: oneOf(...DICTATION_MICS),
      plugin: codeSchema,
      reason: oneOf(...DICTATION_REASONS),
      cause: codeSchema,
      ms: msSchema,
      sinceResultMs: nullOr(msSchema),
      finals: countSchema,
      detail: absentOr(printableUpTo(DICTATION_DETAIL_CHARS)),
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
 * Something went wrong with a mic that ended nothing, without words: `stuck` when the mic showed on with nothing running, `lost-release` when a
 * press came while one whose release never came was still held, `notice` when the plugin said something while dictation went on; with the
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
