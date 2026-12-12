// The page's dictation ends in the server log: one line for each recognition that ended on a page, without its words, so the operator can see
// in the log viewer why dictation stops; and one for each release of the microphone stream the page holds open between dictations on iPhone and iPad.
import { DICTATION_END, MIC_RELEASED } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine, MicReleasedLine } from '@volant/shared/routes/logRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** How many lines one page may log in {@link DICTATION_WINDOW_MS}; the rest of that time's lines are counted, then dropped. */
export const DICTATION_LINES = 30;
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
  ];

  return `Dictation ended: ${fields.join(' ')}`;
}

/** The log line for a held microphone stream the page released. */
export function micReleasedLine(line: MicReleasedLine): string {
  return [
    `Microphone released: reason=${line.reason} held=${seconds(line.heldMs)} dictations=${line.dictations} browser=${JSON.stringify(line.browser)}`,
    `app=${line.installed ? 'installed' : 'browser'}`,
    ...(line.lateMs >= 1_000 ? [`sentLate=${seconds(line.lateMs)}`] : []),
  ].join(' ');
}

/**
 * `page-dictation-end` and `page-mic-released`: write a page's dictation end and microphone release to the server log, together at most
 * {@link DICTATION_LINES} a minute from each page.
 */
export function dictationLogRoutes(log: (line: string) => void, now: () => number): RouteHandler[] {
  const windows = new Map<string, { from: number; lines: number }>();
  /** Whether the page may log another line now. */
  const admit = (key: string): boolean => {
    const at = now();

    for (const [page, window] of windows) {
      if (at - window.from >= DICTATION_WINDOW_MS) {
        if (window.lines > DICTATION_LINES) log(`Dictation ended: ${window.lines - DICTATION_LINES} more lines from one page were not logged`);
        windows.delete(page);
      }
    }

    const window = windows.get(key) ?? { from: at, lines: 0 };

    windows.set(key, window);
    window.lines++;

    return window.lines <= DICTATION_LINES;
  };

  return [
    handleRoute(DICTATION_END, async (line, { key }) => {
      if (!admit(key)) return { status: 200, body: { logged: false } };
      log(dictationLine(line));
      return { status: 200, body: { logged: true } };
    }),
    handleRoute(MIC_RELEASED, async (line, { key }) => {
      if (!admit(key)) return { status: 200, body: { logged: false } };
      log(micReleasedLine(line));
      return { status: 200, body: { logged: true } };
    }),
  ];
}
