// The page's lines in the server log, without its words: one for each tap on Send that did nothing, and one for each error the page did not catch.
import { DEAD_SEND, PAGE_ERROR } from '@volant/shared/routes/logRoutes';
import type { DeadSendLine, PageErrorLine } from '@volant/shared/routes/logRoutes';
import type { LogLevel } from '@volant/domain/contract/log';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** How many lines of each kind one page may log in {@link PAGE_LINES_MS}; the rest of that time's lines are counted, then dropped. */
export const PAGE_LINES = 10;
export const PAGE_LINES_MS = 60_000;

const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)}s`;
/** The log line for a tap on Send that did nothing. */
export function deadSendLine(line: DeadSendLine): string {
  return [
    `Send tap did nothing: browser=${JSON.stringify(line.browser)} app=${line.installed ? 'installed' : 'browser'}`,
    ...(line.lateMs >= 1_000 ? [`sentLate=${seconds(line.lateMs)}`] : []),
    line.trace,
  ].join(' ');
}

/** The log line for an error the page did not catch. */
export function pageErrorLine(line: PageErrorLine): string {
  return [
    `Page error: kind=${line.kind} name=${line.name}`,
    `at=${line.frames.length === 0 ? 'none' : line.frames.join(',')}`,
    `browser=${JSON.stringify(line.browser)}`,
    `app=${line.installed ? 'installed' : 'browser'}`,
    ...(line.lateMs >= 1_000 ? [`sentLate=${seconds(line.lateMs)}`] : []),
  ].join(' ');
}

/** `page-dead-send` and `page-error`: write a page's lines to the server log, at most {@link PAGE_LINES} of each kind a minute from each page. */
export function pageLogRoutes(log: (line: string, level?: LogLevel) => void, now: () => number): RouteHandler[] {
  /** Whether the page keyed `key` may log another line now, saying the lines dropped once the window ends. */
  const budget = (dropped: (lines: number) => string) => {
    const windows = new Map<string, { from: number; lines: number }>();

    return (key: string): boolean => {
      const at = now();

      for (const [page, window] of windows) {
        if (at - window.from >= PAGE_LINES_MS) {
          if (window.lines > PAGE_LINES) log(dropped(window.lines - PAGE_LINES), 'warn');
          windows.delete(page);
        }
      }

      const window = windows.get(key) ?? { from: at, lines: 0 };

      windows.set(key, window);
      window.lines++;

      return window.lines <= PAGE_LINES;
    };
  };
  const admitTap = budget((lines) => `Send tap did nothing: ${lines} more taps from one page were not logged`);
  const admitError = budget((lines) => `Page error: ${lines} more errors from one page were not logged`);

  return [
    handleRoute(DEAD_SEND, async (line, { key }) => {
      if (!admitTap(key)) return { status: 200, body: { logged: false } };
      log(deadSendLine(line), 'warn');
      return { status: 200, body: { logged: true } };
    }),
    handleRoute(PAGE_ERROR, async (line, { key }) => {
      if (!admitError(key)) return { status: 200, body: { logged: false } };
      log(pageErrorLine(line), 'error');
      return { status: 200, body: { logged: true } };
    }),
  ];
}
