// What the page's three mics share: the composer's, a question card's (cardDictation.ts) and the hold-to-talk button (holdToTalk.tsx). They
// dictate with the provider of the plugin the operator chose (`web.dictation`), one at a time (`MicGroup`), and each end goes to the server log
// as one line without its words (`page-dictation-end`), so the operator can see why dictation stops. A line the page cannot send yet waits, up
// to `DICTATION_LOG_WAITING`, for the connection (pageLog.ts).
import { DICTATION_BROWSER_CHARS, DICTATION_DETAIL_CHARS, DICTATION_END, DICTATION_PROBLEM, DICTATION_TRACE_CHARS } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine, DictationProblemLine } from '@volant/shared/routes/logRoutes';
import type { Route } from '@volant/shared/routes/route';
import { logQueue, MAX_LATE_MS } from '../shell/pageLog.js';
import type { Logged } from '../shell/pageLog.js';
import type { DictationProvider } from '../plugins/dictationProvider.js';
import { MicGroup } from './dictation.js';
import type { DictationEnd } from './dictation.js';

export type MicName = DictationEndLine['mic'];

/** How many lines wait for the connection; the oldest goes first. */
export const DICTATION_LOG_WAITING = 20;

/** The longest distance the log line can say. */
const MAX_PX = 100_000;

/** The part of `navigator` the line reads. */
export interface VoiceBrowser {
  readonly userAgent: string;
  readonly onLine: boolean;
  readonly userAgentData?: { readonly brands?: ReadonlyArray<{ brand: string; version: string }>; readonly mobile?: boolean } | undefined;
}

export interface PageVoicePorts {
  callRoute<Line extends DictationEndLine | DictationProblemLine>(route: Route<Line, { logged: boolean }>, input: Line): Logged;
  readonly connection: { state(): string; connected(): boolean; subscribe(listener: () => void): () => void };
  /** Whether the page runs as the installed app. */
  installed(): boolean;
  now(): number;
  readonly browser: VoiceBrowser;
  readonly document: Pick<Document, 'visibilityState' | 'hasFocus' | 'addEventListener'>;
  /** The ID of the plugin that dictates now, null for none, its provider, and a way to hear either change. */
  readonly chosen: { id(): string | null; provider(): DictationProvider | null; subscribe(listener: () => void): () => void };
}

/** The browser's brand and version, as `Google Chrome 131 mobile`, or its user agent where it gives no brands, as Safari and Firefox. */
export function browserName(browser: VoiceBrowser): string {
  const brands = browser.userAgentData?.brands?.filter((one) => !/not.?a.?brand/i.test(one.brand)) ?? [];
  const brand = brands.find((one) => one.brand !== 'Chromium') ?? brands[0];
  const name = brand === undefined ? browser.userAgent : `${brand.brand} ${brand.version}${browser.userAgentData?.mobile === true ? ' mobile' : ''}`;

  return name.slice(0, DICTATION_BROWSER_CHARS);
}

/** A cause as the log takes it: letters, digits, `:` and `-`, starting with a letter, at most 40 characters. */
const codeOf = (cause: string): string => {
  const code = cause.replace(/[^A-Za-z0-9:-]/g, '-').slice(0, 40);

  return /^[A-Za-z]/.test(code) ? code : `x${code.slice(0, 39)}`;
};

/** How a hold-to-talk press that ended its dictation went: how long the finger was down, how far it moved, and how far off the button's edge it was. */
export interface PressEnd {
  readonly ms: number;
  readonly movedPx: number;
  readonly offPx: number;
}

/** The mics' provider and group, and the log of their ends. */
export interface PageVoice {
  /** What turns speech into words now; null with dictation off, or its plugin not running here. */
  provider(): DictationProvider | null;
  /** Runs `listener` after the provider changed; gives its end. */
  subscribe(listener: () => void): () => void;
  readonly mics: MicGroup;
  /** Logs a mic's dictation end, with the hold-to-talk press that ended it, if one did. */
  report(mic: MicName, end: DictationEnd, press?: PressEnd): void;
  /** Logs a mic's problem that ended nothing, as `stuck`, with the dictation's trace, or a dead composer tap (composerTaps.ts). */
  problem(mic: MicName, problem: string, trace: string): void;
}

/** A voice with no provider and no log, for a composer built alone. */
export const quietVoice = (): PageVoice => ({ provider: () => null, subscribe: () => () => {}, mics: new MicGroup(), report: () => {}, problem: () => {} });

/** Printable characters and `…` alone, as the log takes a trace or a provider's detail. */
const printable = (text: string): string => text.replace(/[^ !#-~…]/g, '-');

/** A trace as the log takes it, its newest part where it is too long. */
const traceOf = (trace: string): string => {
  const kept = printable(trace);

  return kept.length <= DICTATION_TRACE_CHARS ? kept : `…${kept.slice(kept.length - DICTATION_TRACE_CHARS + 1)}`;
};

export function pageVoice({ callRoute, connection, installed, now, browser, document, chosen }: PageVoicePorts, signal: AbortSignal): PageVoice {
  const add = logQueue({ connection, now }, DICTATION_LOG_WAITING, signal);
  const clamp = (ms: number): number => Math.min(Math.max(0, Math.round(ms)), MAX_LATE_MS);
  const mics = new MicGroup();
  const listeners = new Set<() => void>();
  let provider = chosen.provider();
  /** The plugin of the provider, which a dictation its change ends is still logged with. */
  let plugin = chosen.id();

  // Another provider, or none: the mic listening finishes, its words kept, and the last provider lets go of what it holds.
  const follow = (): void => {
    const last = provider;
    const next = chosen.provider();

    if (next !== last) {
      mics.claim(null);
      provider = next;
      last?.release?.();
    }

    plugin = chosen.id();
    if (next === last) return;
    for (const listener of [...listeners]) listener();
  };

  signal.addEventListener('abort', chosen.subscribe(follow));

  return {
    provider: () => provider,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    mics,
    report(mic, end, press) {
      const pixels = (px: number): number => Math.min(Math.max(0, Math.round(px)), MAX_PX);
      const line: Omit<DictationEndLine, 'lateMs'> = {
        mic,
        plugin: codeOf(plugin ?? 'none'),
        reason: end.reason,
        cause: codeOf(end.cause),
        ms: clamp(end.ms),
        sinceResultMs: end.sinceResultMs === null ? null : clamp(end.sinceResultMs),
        finals: Math.min(end.finals, 100_000),
        ...(end.detail === '' ? {} : { detail: printable(end.detail).slice(0, DICTATION_DETAIL_CHARS) }),
        ...(press === undefined ? {} : { pressMs: clamp(press.ms), movedPx: pixels(press.movedPx), offPx: pixels(press.offPx) }),
        ...(end.notable ? { notable: true, trace: traceOf(end.trace) } : {}),
        browser: browserName(browser),
        online: browser.onLine,
        visible: document.visibilityState !== 'hidden',
        focused: document.hasFocus(),
        installed: installed(),
        connection: codeOf(connection.state()),
      };

      add((lateMs) => callRoute(DICTATION_END, { ...line, lateMs }));
    },
    problem(mic, problem, trace) {
      const line = { mic, problem: codeOf(problem), trace: traceOf(trace), browser: browserName(browser), installed: installed() };

      add((lateMs) => callRoute(DICTATION_PROBLEM, { ...line, lateMs }));
    },
  };
}
