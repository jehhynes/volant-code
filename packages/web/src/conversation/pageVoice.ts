// What the page's three mics share: the composer's, a question card's (cardDictation.ts) and the hold-to-talk button (holdToTalk.tsx). One
// recognition listens at a time (`MicGroup`), on iPhone and iPad with the microphone stream held open between dictations (heldMicrophone.ts),
// and each end goes to the server log as one line without its words (`page-dictation-end`), so the operator can see why dictation stops, as
// does each release of the held stream (`page-mic-released`). A line the page cannot send yet waits, up to `DICTATION_LOG_WAITING`, for the
// connection.
import { DICTATION_BROWSER_CHARS, DICTATION_END, MIC_RELEASED } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine, MicReleasedLine } from '@volant/shared/routes/logRoutes';
import type { Route } from '@volant/shared/routes/route';
import type { Called } from '../connection/call.js';
import { MicGroup } from './dictation.js';
import type { DictationEnd } from './dictation.js';
import { heldMicrophone } from './heldMicrophone.js';
import type { HeldMicrophone, HeldMicrophonePorts } from './heldMicrophone.js';

export type MicName = DictationEndLine['mic'];

/** How many lines wait for the connection; the oldest goes first. */
export const DICTATION_LOG_WAITING = 20;

/** The longest wait the log line can say. */
const MAX_LATE_MS = 86_400_000;
/** The longest distance the log line can say. */
const MAX_PX = 100_000;

/** The part of `navigator` the line reads. */
export interface VoiceBrowser {
  readonly userAgent: string;
  readonly onLine: boolean;
  readonly userAgentData?: { readonly brands?: ReadonlyArray<{ brand: string; version: string }>; readonly mobile?: boolean } | undefined;
}

type Logged = Promise<Called<{ logged: boolean }, { status: number; body: Record<string, unknown> }>>;

export interface PageVoicePorts {
  callRoute<Line extends DictationEndLine | MicReleasedLine>(route: Route<Line, { logged: boolean }>, input: Line): Logged;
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
}

/** A group with no log, for a composer built alone. */
export const quietVoice = (): PageVoice => ({ mics: new MicGroup(), microphone: null, report: () => {} });

export function pageVoice({ callRoute, connection, installed, now, browser, document, held = null }: PageVoicePorts, signal: AbortSignal): PageVoice {
  /** Each line waiting, which `send` sends saying how late it is. */
  const waiting: Array<{ send(lateMs: number): Logged; at: number }> = [];
  let sending = false;

  /** Sends the oldest line waiting, then the next; a line the server did not get waits for the connection's next change. */
  const send = (): void => {
    const next = waiting[0];

    if (sending || next === undefined || !connection.connected() || signal.aborted) {
      return;
    }

    sending = true;
    void next.send(Math.min(Math.max(0, now() - next.at), MAX_LATE_MS)).then((answer) => {
      sending = false;

      if ('failed' in answer && answer.failed.status === 0) {
        return;
      }

      // Taken, or refused, which a try again would not change.
      if (waiting[0] === next) waiting.shift();
      send();
    });
  };

  /** Adds a line to send, the oldest dropped past {@link DICTATION_LOG_WAITING}. */
  const add = (line: { send(lateMs: number): Logged; at: number }): void => {
    waiting.push(line);
    if (waiting.length > DICTATION_LOG_WAITING) waiting.shift();
    send();
  };
  const clamp = (ms: number): number => Math.min(Math.max(0, Math.round(ms)), MAX_LATE_MS);

  signal.addEventListener('abort', connection.subscribe(send));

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

              add({ send: (lateMs) => callRoute(MIC_RELEASED, { ...line, lateMs }), at: now() });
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
        ...(press === undefined ? {} : { pressMs: clamp(press.ms), movedPx: pixels(press.movedPx), offPx: pixels(press.offPx) }),
        browser: browserName(browser),
        online: browser.onLine,
        visible: document.visibilityState !== 'hidden',
        focused: document.hasFocus(),
        installed: installed(),
        connection: codeOf(connection.state()),
      };

      add({ send: (lateMs) => callRoute(DICTATION_END, { ...line, lateMs }), at: now() });
    },
  };
}
