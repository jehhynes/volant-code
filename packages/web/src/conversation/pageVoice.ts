// What the page's three mics share: the composer's, a question card's (cardDictation.ts) and the hold-to-talk button (holdToTalk.tsx). One
// recognition listens at a time (`MicGroup`), on iPhone and iPad with the microphone stream held open between dictations (heldMicrophone.ts),
// and each end goes to the server log as one line without its words (`page-dictation-end`), so the operator can see why dictation stops, as
// does each release of the held stream (`page-mic-released`). A line the page cannot send yet waits, up to `DICTATION_LOG_WAITING`, for the
// connection (pageLog.ts).
import { DICTATION_BROWSER_CHARS, DICTATION_END, DICTATION_PROBLEM, DICTATION_TRACE_CHARS, MIC_RELEASED } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine, DictationProblemLine, MicReleasedLine } from '@volant/shared/routes/logRoutes';
import type { Route } from '@volant/shared/routes/route';
import { logQueue, MAX_LATE_MS } from '../shell/pageLog.js';
import type { Logged } from '../shell/pageLog.js';
import { MicGroup } from './dictation.js';
import type { DictationEnd } from './dictation.js';
import { heldMicrophone } from './heldMicrophone.js';
import type { HeldMicrophone, HeldMicrophonePorts } from './heldMicrophone.js';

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
  callRoute<Line extends DictationEndLine | DictationProblemLine | MicReleasedLine>(route: Route<Line, { logged: boolean }>, input: Line): Logged;
  readonly connection: { state(): string; connected(): boolean; subscribe(listener: () => void): () => void };
  /** Whether the page runs as the installed app. */
  installed(): boolean;
  now(): number;
  readonly browser: VoiceBrowser;
  readonly document: Pick<Document, 'visibilityState' | 'hasFocus' | 'addEventListener'>;
  /** Where the page holds the microphone open between dictations (iPhone and iPad): the browser's `getUserMedia` and the window; none elsewhere. */
  readonly held?: Pick<HeldMicrophonePorts, 'getUserMedia' | 'window'> | null;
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

/** The mics' group and the log of their ends. */
export interface PageVoice {
  readonly mics: MicGroup;
  /** The microphone stream held open between dictations; null where the page holds none. */
  readonly microphone: HeldMicrophone | null;
  /** Logs a mic's dictation end, with the hold-to-talk press that ended it, if one did. */
  report(mic: MicName, end: DictationEnd, press?: PressEnd): void;
  /** Logs a mic's problem that ended no recognition, as `stuck`, with the dictation's trace, or a dead composer tap (composerTaps.ts). */
  problem(mic: MicName, problem: string, trace: string): void;
}

/** A group with no log, for a composer built alone. */
export const quietVoice = (): PageVoice => ({ mics: new MicGroup(), microphone: null, report: () => {}, problem: () => {} });

/** A trace as the log takes it: printable characters and `…`, its newest part where it is too long. */
const traceOf = (trace: string): string => {
  const kept = trace.replace(/[^ !#-~…]/g, '-');

  return kept.length <= DICTATION_TRACE_CHARS ? kept : `…${kept.slice(kept.length - DICTATION_TRACE_CHARS + 1)}`;
};

export function pageVoice({ callRoute, connection, installed, now, browser, document, held = null }: PageVoicePorts, signal: AbortSignal): PageVoice {
  const add = logQueue({ connection, now }, DICTATION_LOG_WAITING, signal);
  const clamp = (ms: number): number => Math.min(Math.max(0, Math.round(ms)), MAX_LATE_MS);

  const microphone =
    held === null
      ? null
      : heldMicrophone(
          {
            ...held,
            document,
            now,
            released: (reason, heldMs, dictations) => {
              const line = { reason: codeOf(reason), heldMs: clamp(heldMs), dictations: Math.min(dictations, 100_000), browser: browserName(browser), installed: installed() };

              add((lateMs) => callRoute(MIC_RELEASED, { ...line, lateMs }));
            },
          },
          signal,
        );

  return {
    mics: new MicGroup(),
    microphone,
    report(mic, end, press) {
      const pixels = (px: number): number => Math.min(Math.max(0, Math.round(px)), MAX_PX);
      const line: Omit<DictationEndLine, 'lateMs'> = {
        mic,
        cause: codeOf(end.cause),
        resumed: end.resumed,
        ms: clamp(end.ms),
        sinceResultMs: end.sinceResultMs === null ? null : clamp(end.sinceResultMs),
        results: Math.min(end.results, 100_000),
        finals: Math.min(end.finals, 100_000),
        rollovers: Math.min(end.rollovers, 100_000),
        resumes: Math.min(end.resumes, 100_000),
        startEventMs: end.startEventMs === null ? null : clamp(end.startEventMs),
        audioStartMs: end.audioStartMs === null ? null : clamp(end.audioStartMs),
        soundStartMs: end.soundStartMs === null ? null : clamp(end.soundStartMs),
        noResultMs: end.noResultMs === null ? null : clamp(end.noResultMs),
        held: end.held,
        heldAgeMs: end.heldAgeMs === null ? null : clamp(end.heldAgeMs),
        recAgeMs: end.recAgeMs === null ? null : clamp(end.recAgeMs),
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
