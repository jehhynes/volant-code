// The page's lines in the server log, without its words: one for each error the page did not catch.
import { PAGE_ERROR } from '@volant/shared/routes/logRoutes';
import type { PageErrorLine } from '@volant/shared/routes/logRoutes';
import type { LogLevel } from '@volant/domain/contract/log';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** How many lines one page may log in {@link PAGE_LINES_MS}; the rest of that time's lines are counted, then dropped. */
export const PAGE_LINES = 10;
export const PAGE_LINES_MS = 60_000;

const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)}s`;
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

/** `page-error`: writes a page's lines to the server log, at most {@link PAGE_LINES} a minute from each page. */
export function pageLogRoutes(log: (line: string, level?: LogLevel) => void, now: () => number): RouteHandler[] {
  const windows = new Map<string, { from: number; lines: number }>();
  /** Whether the page keyed `key` may log another line now, saying the lines dropped once the window ends. */
  const admit = (key: string): boolean => {
    const at = now();

    for (const [page, window] of windows) {
      if (at - window.from >= PAGE_LINES_MS) {
        if (window.lines > PAGE_LINES) log(`Page error: ${window.lines - PAGE_LINES} more errors from one page were not logged`, 'warn');
        windows.delete(page);
      }
    }

    const window = windows.get(key) ?? { from: at, lines: 0 };

    windows.set(key, window);
    window.lines++;

    return window.lines <= PAGE_LINES;
  };

  return [
    handleRoute(PAGE_ERROR, async (line, { key }) => {
      if (!admit(key)) return { status: 200, body: { logged: false } };
      log(pageErrorLine(line), 'error');
      return { status: 200, body: { logged: true } };
    }),
  ];
}
