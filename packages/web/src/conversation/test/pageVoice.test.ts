import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { DICTATION_END, DICTATION_PROBLEM, DICTATION_TRACE_CHARS } from '@volant/shared/routes/logRoutes';
import type { DictationEndLine, DictationProblemLine } from '@volant/shared/routes/logRoutes';
import type { DictationProvider } from '../../plugins/dictationProvider.js';
import { browserName, DICTATION_LOG_WAITING, pageVoice } from '../pageVoice.js';
import type { VoiceBrowser } from '../pageVoice.js';

type Answer = { value: { logged: boolean } } | { failed: { status: number; body: Record<string, unknown> } };

/** The log over a connection the test turns on and off; each line sent waits for the test's answer. */
function start(browser: VoiceBrowser = { userAgent: 'Mozilla/5.0 Test', onLine: true }) {
  const clock = { at: 50_000 };
  const sent: Array<{ line: DictationEndLine; answer: (answer: Answer) => void }> = [];
  const problems: Array<{ line: DictationProblemLine; answer: (answer: Answer) => void }> = [];
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState, hasFocus: () => false });
  const listeners = new Set<() => void>();
  let connected = true;
  let choice: { id: string | null; provider: DictationProvider | null } = { id: 'fake', provider: null };
  const choices = new Set<() => void>();
  const closing = new AbortController();
  const voice = pageVoice(
    {
      callRoute: (route, line) => {
        expect([DICTATION_END, DICTATION_PROBLEM]).toContain(route);
        return new Promise((resolve) => void (route !== DICTATION_END ? problems.push({ line: line as DictationProblemLine, answer: resolve }) : sent.push({ line: line as DictationEndLine, answer: resolve })));
      },
      connection: {
        state: () => (connected ? 'live' : 'offline'),
        connected: () => connected,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      },
      installed: () => true,
      now: () => clock.at,
      browser,
      document: doc,
      chosen: { id: () => choice.id, provider: () => choice.provider, subscribe: (listener) => (choices.add(listener), () => void choices.delete(listener)) },
    },
    closing.signal,
  );

  return {
    voice,
    sent,
    problems,
    doc,
    clock,
    connect: (on: boolean): void => {
      connected = on;
      for (const listener of listeners) listener();
    },
    choose: (id: string | null, provider: DictationProvider | null): void => {
      choice = { id, provider };
      for (const listener of choices) listener();
    },
    close: () => closing.abort(),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
/** An end the mic button asked for, not one to diagnose. */
const END = { reason: 'stopped', cause: 'stop', ms: 1, sinceResultMs: null, finals: 0, detail: '', notable: false, trace: '' } as const;

describe("the page's dictation log", () => {
  it('sends one line for each end, with the page and browser around it and no words', () => {
    const { voice, sent } = start();

    voice.report('hold', { reason: 'failed', cause: 'error:network', ms: 61_234.4, sinceResultMs: 800, finals: 3, detail: 'held=reused "x"', notable: false, trace: '+0 start' });
    expect(sent.map((one) => one.line)).toEqual([
      { mic: 'hold', plugin: 'fake', reason: 'failed', cause: 'error:network', ms: 61_234, sinceResultMs: 800, finals: 3, detail: 'held=reused -x-', browser: 'Mozilla/5.0 Test', online: true, visible: true, focused: false, installed: true, connection: 'live', lateMs: 0 },
    ]);
    expect(DICTATION_END.input.parse(sent[0]!.line)).toHaveProperty('value');
  });

  it("adds a notable end's trace, its newest part where it is too long, and sends a mic's problem with its trace", async () => {
    const { voice, sent, problems } = start();
    const long = `+0 start ${'+1 res i=0 n=1 new=0 live=4 '.repeat(100)}+9 end:stop-wait`;

    voice.report('composer', { ...END, cause: 'stop-wait', notable: true, trace: '+0 start +5 "x"\n' });
    voice.report('composer', { ...END, cause: 'stop-wait', notable: true, trace: long });
    voice.problem('card', 'stuck', '+0 start +40 state:listening');
    sent[0]!.answer({ value: { logged: true } });
    await flush();
    sent[1]!.answer({ value: { logged: true } });
    await flush();

    expect(sent[0]!.line).toMatchObject({ notable: true, trace: '+0 start +5 -x--' });
    expect(sent[1]!.line.trace).toHaveLength(DICTATION_TRACE_CHARS);
    expect(sent[1]!.line.trace!.startsWith('…') && sent[1]!.line.trace!.endsWith('+9 end:stop-wait')).toBe(true);
    for (const one of sent) expect(DICTATION_END.input.parse(one.line)).toHaveProperty('value');
    expect(problems.map((one) => one.line)).toEqual([{ mic: 'card', problem: 'stuck', trace: '+0 start +40 state:listening', browser: 'Mozilla/5.0 Test', installed: true, lateMs: 0 }]);
    expect(DICTATION_PROBLEM.input.parse(problems[0]!.line)).toHaveProperty('value');
  });

  it('adds the hold-to-talk press that ended a dictation, in whole milliseconds and pixels', () => {
    const { voice, sent } = start();

    voice.report('hold', { ...END, cause: 'cancel' }, { ms: 940.6, movedPx: 111.7, offPx: 63.6 });
    expect(sent.map((one) => [one.line.pressMs, one.line.movedPx, one.line.offPx])).toEqual([[941, 112, 64]]);
  });

  it('keeps the lines it cannot send while offline, the newest few, and sends them in order once the page is back, saying how late', async () => {
    const { voice, sent, clock, connect } = start();

    connect(false);
    for (let i = 0; i < DICTATION_LOG_WAITING + 2; i++) voice.report('composer', { ...END, cause: `cause-${i}` });
    expect(sent).toEqual([]);
    clock.at += 7_000;
    connect(true);
    expect(sent.map((one) => [one.line.cause, one.line.connection, one.line.lateMs])).toEqual([['cause-2', 'offline', 7_000]]);

    // One the server did not get waits for the connection's next change; a refusal is not tried again.
    sent[0]!.answer({ failed: { status: 0, body: {} } });
    await flush();
    expect(sent).toHaveLength(1);
    connect(true);
    expect(sent.map((one) => one.line.cause)).toEqual(['cause-2', 'cause-2']);
    sent[1]!.answer({ failed: { status: 400, body: {} } });
    await flush();
    expect(sent.map((one) => one.line.cause)).toEqual(['cause-2', 'cause-2', 'cause-3']);
    sent[2]!.answer({ value: { logged: true } });
    await flush();
    expect(sent.at(-1)!.line.cause).toBe('cause-4');
  });

  it('sends nothing once the page closes', () => {
    const { voice, sent, connect, close } = start();

    connect(false);
    voice.report('card', { ...END, cause: 'stop' });
    close();
    connect(true);
    expect(sent).toEqual([]);
  });

  it('names the browser by its brand and version, else by its user agent, and sends a cause the log takes', async () => {
    const agent = 'Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604.1';

    expect(browserName({ userAgent: agent, onLine: true, userAgentData: { brands: [{ brand: 'Not_A Brand', version: '8' }, { brand: 'Chromium', version: '131' }, { brand: 'Google Chrome', version: '131' }], mobile: true } })).toBe('Google Chrome 131 mobile');
    expect(browserName({ userAgent: agent, onLine: true, userAgentData: { brands: [{ brand: 'Chromium', version: '131' }] } })).toBe('Chromium 131');
    expect(browserName({ userAgent: agent, onLine: true })).toBe(agent);
    expect(browserName({ userAgent: 'x'.repeat(500), onLine: true })).toHaveLength(120);

    const { voice, sent } = start();

    voice.report('composer', { ...END, cause: 'error:some odd/code' });
    voice.report('composer', { ...END, cause: '9-lives' });
    expect(sent[0]!.line.cause).toBe('error:some-odd-code');
    sent[0]!.answer({ value: { logged: true } });
    await flush();
    expect(sent[1]!.line.cause).toBe('x9-lives');
    for (const one of sent) expect(DICTATION_END.input.parse(one.line)).toHaveProperty('value');
  });

  it('finishes the mic listening when another provider is chosen, logs it with the plugin it ran on, and lets the last provider go of what it holds', () => {
    const { voice, sent, choose } = start();
    const provider = (): DictationProvider & { release: Mock } => ({ available: () => true, start: vi.fn(), release: vi.fn() });
    const [first, second] = [provider(), provider()];
    const seen: Array<DictationProvider | null> = [];

    choose('first', first);
    voice.subscribe(() => void seen.push(voice.provider()));
    voice.mics.join(() => voice.report('composer', { ...END, cause: 'other-mic' }));
    // The same provider again changes nothing.
    choose('first', first);
    expect([sent.length, first.release.mock.calls.length, seen.length]).toEqual([0, 0, 0]);

    choose('second', second);
    expect(sent.map((one) => one.line.plugin)).toEqual(['first']);
    expect(first.release).toHaveBeenCalledOnce();
    choose('off', null);
    expect(second.release).toHaveBeenCalledOnce();
    expect(seen).toEqual([second, null]);
  });
});
