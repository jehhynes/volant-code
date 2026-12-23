// The page's lines in the server log, without words: one for each dictation that ended on a page, so the operator can see in the log viewer why
// dictation stops, or problem of a mic; and one error line for each error the page did not catch.
import { DICTATION_END, DICTATION_PROBLEM, PAGE_ERROR } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine, DictationProblemLine, PageErrorLine } from '@volant/shared/routes/logRoutes';
import type { LogLevel } from '@volant/domain/contract/log';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/**
 * How many dictation lines, and how many error lines, one page may log in {@link DICTATION_WINDOW_MS}; the rest of that time's lines are
 * counted, then dropped. Each has its own count, so an error burst does not crowd out dictation lines.
 */
export const DICTATION_LINES = 30;
export const PAGE_ERROR_LINES = 10;
export const DICTATION_WINDOW_MS = 60_000;

const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)}s`;
/** The log line for a dictation end, with the browser's name quoted as given. */
export function dictationLine(line: DictationEndLine): string {
  const fields = [
    `mic=${line.mic}`,
    `plugin=${line.plugin}`,
    `reason=${line.reason}`,
    `cause=${line.cause}`,
    `ran=${seconds(line.ms)}`,
    `sinceResult=${line.sinceResultMs === null ? 'none' : seconds(line.sinceResultMs)}`,
    `finals=${line.finals}`,
    ...(line.detail === undefined ? [] : [line.detail]),
    ...(line.pressMs === undefined ? [] : [`pressed=${seconds(line.pressMs)}`]),
    ...(line.movedPx === undefined ? [] : [`moved=${line.movedPx}px`]),
    ...(line.offPx === undefined ? [] : [`offButton=${line.offPx}px`]),
    `browser=${JSON.stringify(line.browser)}`,
    `online=${line.online}`,
    `visible=${line.visible}`,
    `focused=${line.focused}`,
    `app=${line.installed ? 'installed' : 'browser'}`,
    `connection=${line.connection}`,
    ...(line.lateMs >= 1_000 ? [`sentLate=${seconds(line.lateMs)}`] : []),
    ...(line.trace === undefined || line.trace === '' ? [] : [`trace="${line.trace}"`]),
  ];

  return `Dictation ended: ${fields.join(' ')}`;
}

/** The log line for a mic's problem that ended nothing. */
export function dictationProblemLine(line: DictationProblemLine): string {
  return [
    `Dictation problem: mic=${line.mic} problem=${line.problem} browser=${JSON.stringify(line.browser)}`,
    `app=${line.installed ? 'installed' : 'browser'}`,
    ...(line.lateMs >= 1_000 ? [`sentLate=${seconds(line.lateMs)}`] : []),
    `trace="${line.trace}"`,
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

/**
 * `page-dictation-end`, `page-dictation-problem` and `page-error`: write a page's dictation ends and problems, together at most
 * {@link DICTATION_LINES} a minute from each page, and its errors, at most {@link PAGE_ERROR_LINES} a minute, to the server log.
 */
export function dictationLogRoutes(log: (line: string, level?: LogLevel) => void, now: () => number): RouteHandler[] {
  /** Whether the page keyed `key` may log another line now, at most `limit` a window, saying the lines dropped once the window ends. */
  const budget = (limit: number, dropped: (lines: number) => string) => {
    const windows = new Map<string, { from: number; lines: number }>();

    return (key: string): boolean => {
      const at = now();

      for (const [page, window] of windows) {
        if (at - window.from >= DICTATION_WINDOW_MS) {
          if (window.lines > limit) log(dropped(window.lines - limit), 'warn');
          windows.delete(page);
        }
      }

      const window = windows.get(key) ?? { from: at, lines: 0 };

      windows.set(key, window);
      window.lines++;

      return window.lines <= limit;
    };
  };
  const admit = budget(DICTATION_LINES, (lines) => `Dictation ended: ${lines} more lines from one page were not logged`);
  const admitError = budget(PAGE_ERROR_LINES, (lines) => `Page error: ${lines} more errors from one page were not logged`);

  return [
    handleRoute(DICTATION_END, async (line, { key }) => {
      if (!admit(key)) return { status: 200, body: { logged: false } };
      // An end to diagnose is a warning, which the log viewer's Warnings level shows apart.
      log(dictationLine(line), line.notable === true ? 'warn' : 'info');
      return { status: 200, body: { logged: true } };
    }),
    handleRoute(PAGE_ERROR, async (line, { key }) => {
      if (!admitError(key)) return { status: 200, body: { logged: false } };
      log(pageErrorLine(line), 'error');
      return { status: 200, body: { logged: true } };
    }),
    handleRoute(DICTATION_PROBLEM, async (line, { key }) => {
      if (!admit(key)) return { status: 200, body: { logged: false } };
      log(dictationProblemLine(line), 'warn');
      return { status: 200, body: { logged: true } };
    }),
  ];
}
