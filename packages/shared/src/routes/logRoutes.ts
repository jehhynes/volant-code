// The server log's page routes: a fixed log's tail, read by the page's sign-in alone, with no page key; and the lines the page writes to the
// server log: each tap on Send that did nothing, and each error the page did not catch.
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

/** The longest browser name and version the log takes. */
export const PAGE_BROWSER_CHARS = 120;

/** A whole number of milliseconds, from 0 to a day. */
const msSchema: Schema<number> = { parse: (value) => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 86_400_000 ? { value: value as number } : { error: 'Expected milliseconds.' }) };

/** A short word or code, as an error's name. */
const codeSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9:-]{0,39}$/.test(value) ? { value } : { error: 'Expected a short code.' }) };

/** The longest trace of a dead tap the log takes: printable characters without quotes. */
export const DEAD_SEND_TRACE_CHARS = 1_000;

const traceSchema: Schema<string> = {
  parse: (value) => (typeof value === 'string' && value.length <= DEAD_SEND_TRACE_CHARS && /^[ !#-~]*$/.test(value) ? { value } : { error: 'Expected printable text.' }),
};

/** A tap on the composer's Send that did nothing (composerTaps.ts): what it hit and why Send did not act, without the page's words. */
export type DeadSendLine = {
  trace: string;
  browser: string;
  installed: boolean;
  /** How long after the tap the page sent the line, as when it waited for the connection. */
  lateMs: number;
};

/** Writes one warning line to the server log for a tap on Send that did nothing; `logged` false when the page sent too many lately. */
export const DEAD_SEND: Route<DeadSendLine, { logged: boolean }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-dead-send`,
  input: expecting('Expected {pageKey, trace, browser, installed, lateMs}.', objectOf<DeadSendLine>({ trace: traceSchema, browser: textUpTo(PAGE_BROWSER_CHARS), installed: booleanSchema, lateMs: msSchema })),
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
      browser: textUpTo(PAGE_BROWSER_CHARS),
      installed: booleanSchema,
      lateMs: msSchema,
    }),
  ),
  response: objectOf<{ logged: boolean }>({ logged: booleanSchema }),
  access: { localOnly: false, scope: 'page', project: 'machine' },
  timeoutMs: COMMAND_MS,
};
