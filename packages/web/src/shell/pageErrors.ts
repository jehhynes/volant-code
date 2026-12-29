// Errors the page did not catch, as an exception or a promise rejected with no handler, go to the server log as error lines (`page-error`), so
// a failure on any device can be read later. A line holds the error's name and its stack's frames, never its message, which can hold draft or
// dictated text, and never a file's path, query or hash.
import { PAGE_ERROR, PAGE_ERROR_FRAMES, PAGE_FRAME } from '@volant/shared/routes/logRoutes';
import type { PageErrorLine } from '@volant/shared/routes/logRoutes';
import type { Route } from '@volant/shared/routes/route';
import { browserName, logQueue } from './pageLog.js';
import type { LogBrowser, Logged, LogQueuePorts } from './pageLog.js';

/** How many errors wait for the connection; the oldest goes first. */
export const PAGE_ERRORS_WAITING = 5;

/** How long the same error, by name and first frame, is sent once. */
export const PAGE_ERROR_REPEAT_MS = 60_000;

/** How many errors the page remembers to send each once. */
const REMEMBERED = 50;

export interface PageErrorsPorts extends LogQueuePorts {
  callRoute(route: Route<PageErrorLine, { logged: boolean }>, input: PageErrorLine): Logged;
  installed(): boolean;
  readonly browser: LogBrowser;
  readonly window: Pick<Window, 'addEventListener'>;
}

/** A name as the log takes it: a short code, else the value's type. */
const nameOf = (error: unknown): string => {
  if (error instanceof Error || (typeof error === 'object' && error !== null && typeof (error as { stack?: unknown }).stack === 'string')) {
    const name = (error as { name?: unknown }).name;

    return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9:-]{0,39}$/.test(name) ? name : 'Error'; // not UI text: an error name for the server log
  }

  return error === null ? 'null' : typeof error;
};

/**
 * The name of an error event that carries no error, by the browser's own message: Chromium's ResizeObserver loop notice and the masked error of
 * a script from another origin; null for any other, whose message is never read further.
 */
export function browserErrorName(message: unknown): string | null {
  if (typeof message !== 'string') return null;
  if (/^ResizeObserver loop /.test(message)) return 'ResizeObserverLoop'; // not UI text: an error name for the server log
  return /^(?:Uncaught )?Script error\.?$/.test(message) ? 'ScriptError' : null; // not UI text: an error name for the server log
}

/** A frame's function name, `?` for none, kept to the characters the log takes. */
const functionOf = (name: string): string => {
  const kept = name.replace(/[^\w$.<>?-]/g, '').slice(0, 80);

  return kept === '' ? '?' : kept;
};

/** A file as the log takes it: the last segment of its path, without query or hash. */
const fileOf = (url: string): string => (url.split(/[?#]/)[0]!.split('/').pop() ?? '').replace(/[^\w.~-]/g, '').slice(0, 80);

/**
 * A stack's frames as `function@file:line:col`: Chrome's `at fn (url:1:2)` and `at url:1:2`, and Safari's and Firefox's `fn@url:1:2`; a line
 * that is neither is skipped.
 */
export function framesOf(stack: string): string[] {
  const frames: string[] = [];

  for (const line of stack.split('\n')) {
    const chrome = /^\s*at (?:(.*?) \()?(.*):(\d+):(\d+)\)?\s*$/.exec(line);
    const webkit = chrome === null ? /^\s*(.*?)@(.*):(\d+):(\d+)\s*$/.exec(line) : null;
    const found = chrome ?? webkit;

    if (found === null) {
      continue;
    }

    const frame = `${functionOf(found[1] ?? '')}@${fileOf(found[2]!)}:${found[3]}:${found[4]}`;

    if (PAGE_FRAME.test(frame)) frames.push(frame);
    if (frames.length === PAGE_ERROR_FRAMES) break;
  }

  return frames;
}

/** Sends each error the page did not catch to the server log, the same one once a minute; a failure while reporting is dropped unreported. */
export function pageErrors(ports: PageErrorsPorts, signal: AbortSignal): void {
  const add = logQueue(ports, PAGE_ERRORS_WAITING, signal);
  /** When each error, by name and first frame, was last sent. */
  const sent = new Map<string, number>();

  const report = (kind: PageErrorLine['kind'], error: unknown, where: { filename?: string; lineno?: number; colno?: number; message?: string } = {}): void => {
    try {
      const stack = (error as { stack?: unknown } | null | undefined)?.stack;
      const message = (error as { message?: unknown } | null | undefined)?.message;
      // Chrome's stack starts with the name and message, which can hold words shaped as a frame, so that head is cut before the frames are read;
      // only the head, since the message's text can also be part of a frame's URL, which framesOf reduces to its file.
      const head = `${String((error as { name?: unknown } | null | undefined)?.name ?? 'Error')}${typeof message === 'string' && message !== '' ? `: ${message}` : ''}`; // not UI text: an error name for the server log
      let frames = typeof stack === 'string' ? framesOf(stack.startsWith(head) ? stack.slice(head.length) : stack) : [];

      // An error with no stack, as a cross-origin script's, has only the event's place.
      if (frames.length === 0 && where.filename !== undefined && where.lineno !== undefined) {
        const frame = `?@${fileOf(where.filename)}:${where.lineno}:${where.colno ?? 0}`;

        frames = PAGE_FRAME.test(frame) ? [frame] : [];
      }

      const name = (error == null ? browserErrorName(where.message) : null) ?? nameOf(error);
      const key = `${kind} ${name} ${frames[0] ?? ''}`;
      const at = ports.now();
      const last = sent.get(key);

      if (last !== undefined && at - last < PAGE_ERROR_REPEAT_MS) {
        return;
      }

      sent.delete(key);
      sent.set(key, at);
      if (sent.size > REMEMBERED) sent.delete(sent.keys().next().value!);

      const line = { kind, name, frames, browser: browserName(ports.browser), installed: ports.installed() };

      add((lateMs) => ports.callRoute(PAGE_ERROR, { ...line, lateMs }));
    } catch {
      // Reporting must not raise the error it would report.
    }
  };

  ports.window.addEventListener('error', (event) => report('error', (event as ErrorEvent).error, event as ErrorEvent), { signal });
  ports.window.addEventListener('unhandledrejection', (event) => report('rejection', (event as PromiseRejectionEvent).reason), { signal });
}
