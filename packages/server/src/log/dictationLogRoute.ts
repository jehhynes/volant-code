// The page's lines in the server log, without words: one for each recognition that ended on a page, so the operator can see in the log viewer
// why dictation stops; one for each release of the microphone stream the page holds open between dictations on iPhone and iPad; and one error
// line for each error the page did not catch.
import { DICTATION_END, DICTATION_PROBLEM, MIC_RELEASED, PAGE_ERROR } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine, DictationProblemLine, MicReleasedLine, PageErrorLine } from '@volant/shared/routes/logRoutes';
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
/** A time in milliseconds, since a start event's 40 ms and 2 s tell a mic that hears nothing from one that works; none in the line where a page from before it was logged left it out, and `none` for null. */
const optional = (name: string, ms: number | null | undefined): string[] => (ms === undefined ? [] : [`${name}=${ms === null ? 'none' : `${ms}ms`}`]);

/** The log line for a dictation end, with the browser's name quoted as given. */
export function dictationLine(line: DictationEndLine): string {
  const fields = [
    `mic=${line.mic}`,
    `cause=${line.cause}`,
    ...(line.resumed === true ? ['resumed'] : []),
    `ran=${seconds(line.ms)}`,
    `sinceResult=${line.sinceResultMs === null ? 'none' : seconds(line.sinceResultMs)}`,
    `results=${line.results}`,
    ...(line.finals === undefined ? [] : [`finals=${line.finals}`]),
    ...(line.rollovers === undefined ? [] : [`rollovers=${line.rollovers}`]),
    ...(line.resumes === undefined ? [] : [`resumes=${line.resumes}`]),
    ...optional('startEvent', line.startEventMs),
    ...optional('audioStart', line.audioStartMs),
    ...optional('soundStart', line.soundStartMs),
    ...optional('noResultAfter', line.noResultMs),
    ...(line.held === undefined ? [] : [`held=${line.held}`]),
    ...(line.heldAgeMs === undefined ? [] : [`heldAgeMs=${line.heldAgeMs === null ? 'none' : line.heldAgeMs}`]),
    ...(line.recAgeMs === undefined ? [] : [`recAgeMs=${line.recAgeMs === null ? 'none' : line.recAgeMs}`]),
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

/** The log line for a mic's problem that ended no recognition. */
export function dictationProblemLine(line: DictationProblemLine): string {
  return [
    `Dictation problem: mic=${line.mic} problem=${line.problem} browser=${JSON.stringify(line.browser)}`,
    `app=${line.installed ? 'installed' : 'browser'}`,
    ...(line.lateMs >= 1_000 ? [`sentLate=${seconds(line.lateMs)}`] : []),
    `trace="${line.trace}"`,
  ].join(' ');
}

/** The log line for a held microphone stream the page released. */
export function micReleasedLine(line: MicReleasedLine): string {
  return [
    `Microphone released: reason=${line.reason} held=${seconds(line.heldMs)} dictations=${line.dictations} browser=${JSON.stringify(line.browser)}`,
    `app=${line.installed ? 'installed' : 'browser'}`,
    ...(line.lateMs >= 1_000 ? [`sentLate=${seconds(line.lateMs)}`] : []),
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
 * `page-dictation-end`, `page-dictation-problem`, `page-mic-released` and `page-error`: write a page's dictation ends, problems and
 * microphone releases, together at most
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
    handleRoute(MIC_RELEASED, async (line, { key }) => {
      if (!admit(key)) return { status: 200, body: { logged: false } };
      log(micReleasedLine(line));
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
