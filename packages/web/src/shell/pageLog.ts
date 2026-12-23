// The lines the page writes to the server log (errors, pageErrors.ts; taps on Send that did nothing, composerTaps.ts), each queue
// sent in order to the page's own environment. A line the page cannot send yet waits, up to the queue's limit, for the connection.
import { PAGE_BROWSER_CHARS } from '@volant/shared/routes/logRoutes';
import type { Called } from '../connection/call.js';

export type Logged = Promise<Called<{ logged: boolean }, { status: number; body: Record<string, unknown> }>>;

/** The part of `navigator` a line reads. */
export interface LogBrowser {
  readonly userAgent: string;
  readonly userAgentData?: { readonly brands?: ReadonlyArray<{ brand: string; version: string }>; readonly mobile?: boolean } | undefined;
}

/** The browser's brand and version, as `Google Chrome 131 mobile`, or its user agent where it gives no brands, as Safari and Firefox. */
export function browserName(browser: LogBrowser): string {
  const brands = browser.userAgentData?.brands?.filter((one) => !/not.?a.?brand/i.test(one.brand)) ?? [];
  const brand = brands.find((one) => one.brand !== 'Chromium') ?? brands[0];
  const name = brand === undefined ? browser.userAgent : `${brand.brand} ${brand.version}${browser.userAgentData?.mobile === true ? ' mobile' : ''}`;

  return name.slice(0, PAGE_BROWSER_CHARS);
}

/** The longest wait a log line can say. */
const MAX_LATE_MS = 86_400_000;

export interface LogQueuePorts {
  readonly connection: { connected(): boolean; subscribe(listener: () => void): () => void };
  now(): number;
}

/** A queue of log lines, `limit` long, the oldest dropped first; `add` takes a line's send, given how late it is, in milliseconds. */
export function logQueue({ connection, now }: LogQueuePorts, limit: number, signal: AbortSignal): (send: (lateMs: number) => Logged) => void {
  const waiting: Array<{ send(lateMs: number): Logged; at: number }> = [];
  let sending = false;
  /** Whether the connection changed while a line was on its way, so one the server did not get is tried again at once. */
  let changed = false;

  /** Sends the oldest line waiting, then the next; a line the server did not get waits for the connection's next change. */
  const next = (): void => {
    const line = waiting[0];

    if (sending || line === undefined || !connection.connected() || signal.aborted) {
      return;
    }

    let answered: Logged;

    // A send that throws is dropped as one that failed, so it cannot hold the queue.
    try {
      answered = line.send(Math.min(Math.max(0, now() - line.at), MAX_LATE_MS));
    } catch (error) {
      answered = Promise.reject(error as Error);
    }

    sending = true;
    changed = false;
    void answered.then(
      (answer) => {
        sending = false;

        if ('failed' in answer && answer.failed.status === 0) {
          if (changed) next();
          return;
        }

        // Taken, or refused, which a try again would not change.
        if (waiting[0] === line) waiting.shift();
        next();
      },
      () => {
        sending = false;
        if (waiting[0] === line) waiting.shift();
        next();
      },
    );
  };

  signal.addEventListener(
    'abort',
    connection.subscribe(() => {
      if (sending) changed = true;
      next();
    }),
  );

  return (send) => {
    waiting.push({ send, at: now() });
    if (waiting.length > limit) waiting.shift();
    next();
  };
}
