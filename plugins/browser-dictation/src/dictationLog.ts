// The browser's dictations in the server log, without words: a line for each end, with a trace of events for one to diagnose, since browsers
// stop, repeat and go deaf in ways only the log shows.
import type { DictationEvents, DictationStop } from '../../../packages/web/src/plugins/dictationProvider.js';

/** How many events a trace keeps, and its longest text. */
export const TRACE_EVENTS = 80;
export const TRACE_CHARS = 1_800;
/** The longest line the plugin's server module logs, and how many wait where it does not answer. */
export const LINE_CHARS = 3_000;
export const LINES_WAITING = 20;

/** An end with its cause for the log, as `error:network`. */
export interface RunEnd extends DictationStop {
  readonly cause: string;
}

/** What a run tells the page and the log. */
export interface RunEvents extends Omit<DictationEvents, 'ended'> {
  /** Adds an event to the trace; `diagnose` makes this dictation's end one to diagnose. */
  note(code: string, diagnose?: boolean): void;
  ended(end: RunEnd): void;
}

/** How a dictation ended, for the log. */
export interface LoggedEnd {
  readonly reason: DictationStop['reason'];
  readonly cause: string;
  /** How long it ran, and how long since its last words, null with none, in milliseconds; and how many times it gave words that will not change. */
  readonly ms: number;
  readonly sinceResultMs: number | null;
  readonly finals: number;
  /** The run's own facts (`BrowserRun.detail`). */
  readonly detail: string;
  /** Whether it said why it stopped, repeated words or the run asked; and then the trace, else ''. */
  readonly notable: boolean;
  readonly trace: string;
}

export interface DictationLogPorts {
  now(): number;
  ended(end: LoggedEnd): void;
  /** Dictation goes on, but told the operator something is wrong. */
  noticed(trace: string): void;
}

/** Words as the duplicate checks compare them: lower case, spaces collapsed. */
const plain = (words: string): string => words.toLowerCase().replace(/\s+/g, ' ').trim();
/** Whether `words` repeat `earlier`: the same, or, 12 characters or more, inside it, so a short common word said again does not count. */
const repeats = (earlier: string, words: string): boolean => words !== '' && (earlier === words || (words.length >= 12 && earlier.includes(words)));

/** One dictation's events on their way to the page, traced for the log. */
export class DictationLog implements RunEvents {
  /** The run's own facts at the end. */
  detail: () => string = () => '';
  readonly #startedAt: number;
  #trail: string[] = [];
  #given: string[] = [];
  #live = '';
  #lastWordsAt: number | null = null;
  #diagnose = false;

  constructor(
    private readonly page: DictationEvents,
    private readonly ports: DictationLogPorts,
  ) {
    this.#startedAt = ports.now();
    this.note('start');
  }

  /** The newest events that fit {@link TRACE_CHARS}, each `+<ms since the start> <code>`. */
  trace(): string {
    const all = this.#trail.join(' ');

    return all.length <= TRACE_CHARS ? all : `…${all.slice(all.indexOf(' +', all.length - TRACE_CHARS + 1))}`;
  }

  note(code: string, diagnose = false): void {
    this.#diagnose ||= diagnose;
    this.#trail.push(`+${Math.max(0, Math.round(this.ports.now() - this.#startedAt))} ${code.replace(/[^A-Za-z0-9:=, -]/g, '-').slice(0, 60)}`);
    if (this.#trail.length > TRACE_EVENTS) this.#trail.shift();
  }

  listening(): void {
    this.page.listening();
  }

  interim(text: string): void {
    this.#live = text;
    if (text.trim() !== '') this.#lastWordsAt = this.ports.now();
    this.page.interim(text);
  }

  final(text: string): void {
    this.#lastWordsAt = this.ports.now();
    this.#check('final', text, this.#given);
    this.page.final(text);
  }

  notice(text: string): void {
    this.page.notice(text);
    this.ports.noticed(this.trace());
  }

  ended({ cause, ...stop }: RunEnd): void {
    this.#end(stop.reason, cause, stop.error !== undefined);
    this.page.ended(stop);
  }

  /** The page ended it, as for a Send or a hidden page. */
  cancelled(): void {
    this.#end('stopped', 'page', false);
  }

  #end(reason: DictationStop['reason'], cause: string, said: boolean): void {
    // The page keeps the words that may still change.
    this.#check('live', this.#live, this.#given.slice(-1));
    this.note(`end:${cause}`);

    const now = this.ports.now();
    const notable = said || this.#diagnose;

    this.ports.ended({ reason, cause, ms: now - this.#startedAt, sinceResultMs: this.#lastWordsAt === null ? null : now - this.#lastWordsAt, finals: this.#given.length, detail: this.detail(), notable, trace: notable ? this.trace() : '' });
  }

  /** Notes, without the words, those that repeat `earlier` ones. */
  #check(kind: 'final' | 'live', text: string, earlier: readonly string[]): void {
    const words = plain(text);

    if (words === '') return;
    if (earlier.some((one) => repeats(one, words))) this.note(`dup:${kind} len=${words.length}`, true);
    if (kind === 'final') this.#given.push(words);
  }
}

const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)}s`;

/** The log line of an end, with the page around it. */
export const endLine = (end: LoggedEnd, page: string): string =>
  [
    `Dictation ended: reason=${end.reason} cause=${end.cause} ran=${seconds(end.ms)} sinceResult=${end.sinceResultMs === null ? 'none' : seconds(end.sinceResultMs)} finals=${end.finals}`,
    ...(end.detail === '' ? [] : [end.detail]),
    page,
    ...(end.trace === '' ? [] : [`trace="${end.trace}"`]),
  ].join(' ');

export interface Line {
  readonly text: string;
  readonly warn: boolean;
}

/** Sends lines in order; one that got no answer waits for the next, the oldest of too many dropped. */
export function lineQueue(send: (line: Line) => Promise<unknown>): (line: Line) => void {
  const waiting: Line[] = [];
  let sending = false;

  return (line) => {
    waiting.push({ ...line, text: line.text.replace(/[^ -~…]/g, '-').slice(0, LINE_CHARS) });
    if (waiting.length > LINES_WAITING) waiting.shift();
    if (sending) return;
    sending = true;
    void (async () => {
      try {
        for (let next = waiting[0]; next !== undefined; next = waiting[0]) {
          await send(next);
          if (waiting[0] === next) waiting.shift();
        }
      } catch {
        // Kept for the next dictation's line.
      } finally {
        sending = false;
      }
    })();
  };
}
