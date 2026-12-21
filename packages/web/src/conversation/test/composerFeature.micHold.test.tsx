import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { failureOf } from '../../connection/request.js';
import { Store } from '../../shell/store.js';
import { toast } from '../../shell/toast.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';
import { scope, sendAnswer, session } from '../../test/pageFixtures.js';
import { composerFeature, HOLD_OFFLINE } from '../composerFeature.js';
import { MicGroup, STOP_WAIT_MS } from '../dictation.js';
import type { DictationEnd } from '../dictation.js';
import type { PressEnd } from '../pageVoice.js';
import { HOLD_KEEP, HOLD_LOST, HOLD_PRESS_MS, holdLost } from '../pressHold.js';
import { pageKey } from '../../test/pageKeys.js';
import { TAP_WAIT_MS } from '../composerTaps.js';
import type { DraftKindSpec } from '../kindDrafts.js';

// Immediates, not timer turns, which the tests' fake timers hold.
const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

interface Shown {
  readonly connected: boolean;
  readonly session: SessionView | null;
}

/**
 * A composer whose sends and dictation ends are recorded, with the session shown and the connection in the test's slice, and a draft shown in
 * the conversation's place while `cover` names its owner.
 */
function start({ taps = false, hang = false }: { taps?: boolean; hang?: boolean } = {}) {
  (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  const host = document.createElement('div');
  const toastHost = document.createElement('div');
  const closing = new AbortController();
  const store = new Store();
  const shown = store.own<'shown', Shown>('shown', { connected: true, session: session() });
  const covered = store.own<'covered', string | null>('covered', null);
  const toastBox = toast(toastHost);
  const sends: Array<Record<string, unknown>> = [];
  const reports: Array<{ mic: string; cause: string; press: PressEnd | undefined }> = [];
  const problems: Array<{ mic: string; problem: string; trace: string }> = [];
  let ops = 0;
  const route = (declared: { path: string }, body: Record<string, unknown>) => {
    const name = declared.path.slice(declared.path.lastIndexOf('/') + 1);

    if (name !== 'send') {
      return Promise.resolve({ failed: { status: 404, body: { error: `No answer for ${name}.` }, failure: failureOf(404) } });
    }

    sends.push(body);
    if (hang) return new Promise(() => {});
    return Promise.resolve({ value: sendAnswer(`m${sends.length}`) });
  };
  const composer = composerFeature(
    {
      store,
      host,
      server: {
        requests: { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>), fetch: vi.fn() },
        callRoute: ((declared: { path: string }, input: Record<string, unknown>) => route(declared, input)) as never,
        callRetrying: ((declared: { path: string }, build: () => Record<string, unknown>) => route(declared, build())) as never,
        newOp: () => `op-${++ops}`,
      },
      signal: closing.signal,
      voice: { mics: new MicGroup(), microphone: null, report: (mic: string, end: DictationEnd, press?: PressEnd) => void reports.push({ mic, cause: end.cause, press }), problem: (mic: string, problem: string, trace: string) => void problems.push({ mic, problem, trace }) },
      // With `taps`, the mic's box is x 0 to 40 and Send's x 100 to 140, both y 0 to 40; without, neither has a box, so no tap is watched.
      taps: {
        box: (element) => {
          const left = !taps ? 0 : element.classList.contains('mic') ? 0 : 100;

          return { left, right: taps ? left + 40 : 0, top: 0, bottom: taps ? 40 : 0, width: taps ? 40 : 0, height: taps ? 40 : 0 };
        },
        hit: (x) => (x >= 100 ? host.querySelector('.send') : host.querySelector('.mic')),
      },
    },
    {
      session: { scope: () => scope, session: () => shown.get().session, items: () => [], subscribe: shown.subscribe as never },
      connection: { connected: () => shown.get().connected, key: () => pageKey('pk'), state: () => 'live', check: () => {}, subscribe: (listener) => shown.subscribe(() => listener()) },
      selection: { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1, placeholder: () => null, subscribe: () => () => {} },
      layout: { listing: () => false, maximized: () => false, maximize: () => {}, subscribe: () => () => {} },
      tabs: { homeShown: () => true, homeChosen: () => true, showHome: () => {} },
      cards: { chip: () => ({ count: 0, hidden: true, go: () => {} }), subscribe: () => () => {} },
      parts: () => ({ links: { pool: { row: () => null } } }),
      place: () => null,
      cover: { owner: () => covered.get(), kind: () => (covered.get() === null ? null : 'new-work-item'), subscribe: (listener) => covered.subscribe(() => listener()) },
    },
  );

  document.body.append(host);

  const box = host.querySelector('textarea')!;
  const mic = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('button.mic')!;
  /** A pointer event on the mic at (x, y) at `at` ms; the mic's box is jsdom's empty one at (0, 0), so a point far from it and the press is clearly away. */
  const pointer = (type: string, x = 0, y = 0, at?: number, primary?: boolean): boolean => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });

    Object.defineProperty(event, 'pointerId', { value: 1 });
    if (primary !== undefined) Object.defineProperty(event, 'isPrimary', { value: primary });
    if (at !== undefined) Object.defineProperty(event, 'timeStamp', { value: at });
    return mic().dispatchEvent(event);
  };

  return {
    composer,
    box,
    mic,
    pointer,
    sends,
    reports,
    problems,
    /** A tap on Send at (120, 20): press, release and click, as a finger's. */
    tapSend: (): void => {
      const send = host.querySelector<HTMLButtonElement>('button.send')!;

      for (const type of ['pointerdown', 'pointerup']) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 120, clientY: 20, button: 0 });

        Object.defineProperty(event, 'pointerId', { value: 7 });
        Object.defineProperty(event, 'pointerType', { value: 'touch' });
        send.dispatchEvent(event);
      }

      send.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    },
    /** The click a browser fires after a pointer's release, or the keyboard's (`detail` 0). */
    click: (detail: number): boolean => mic().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })),
    /** Presses the mic and keeps it down past the hold's threshold. */
    hold: (x = 0, y = 0, at?: number): void => {
      pointer('pointerdown', x, y, at);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
    },
    /** The line over the mic, or null. */
    line: (): string | null => host.querySelector('.mic-hold-line')?.textContent ?? null,
    type: (text: string): void => {
      box.value = text;
      box.dispatchEvent(new Event('input'));
    },
    show: (change: Partial<Shown>): void => shown.set({ ...shown.get(), ...change }),
    cover: (owner: string | null): void => covered.set(owner),
    error: (): string | null => (toastBox.current()?.tone === 'danger' ? toastBox.current()!.text : null),
    close: () => {
      closing.abort();
      toastBox.close();
      host.remove();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
  FakeRecognition.made = [];
});

describe("the composer's mic, tapped or held", () => {
  it('names both: tap to turn dictation on or off, hold to talk and send', () => {
    const { mic, close } = start();

    expect(mic().getAttribute('aria-label')).toMatch(/^Mic off\. Tap to start dictation.* Hold to talk and send the box on release; slide away to keep the words without sending\.$/);
    expect(mic().dataset['tip']).toMatch(/Tap .*Hold to talk/);
    close();
  });

  it('turns dictation on with a tap and off with the next, the click that follows each release changing nothing, and the keyboard still toggles', async () => {
    const { mic, pointer, click, sends, line, close } = start();

    pointer('pointerdown');
    expect(FakeRecognition.last!.started).toBe(true);
    pointer('pointerup');
    click(1);
    FakeRecognition.last!.listen();
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect([mic().className, mic().getAttribute('aria-pressed'), line(), FakeRecognition.last!.stopped, FakeRecognition.made.length]).toEqual(['mic listening', 'true', null, false, 1]);

    pointer('pointerdown');
    pointer('pointerup');
    click(1);
    await flush();
    expect([FakeRecognition.last!.stopped, FakeRecognition.made.length, sends]).toEqual([true, 1, []]);
    FakeRecognition.last!.end();
    await flush();

    // Enter or Space on the focused mic.
    click(0);
    expect(FakeRecognition.made.length).toBe(2);
    close();
  });

  it('dictates into the box while held, says a release sends, and on release sends the whole box once, the words still being heard as they are', async () => {
    const { mic, hold, pointer, type, box, sends, line, close } = start();

    type('draft');
    hold();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['fix the', true], ['login', false]);
    await flush();
    expect([mic().className, line(), box.value]).toEqual(['mic listening held', null, 'draft fix the']);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => [one['text'], one['dictated']])).toEqual([['draft fix the login', true]]);
    expect([box.value, FakeRecognition.last!.aborted, mic().className, line()]).toEqual(['', true, 'mic off', null]);
    close();
  });

  it('puts each word in the box once across a stop: a late final, the stop wait running out, and events after the end', async () => {
    const { composer, pointer, click, box, close } = start();
    const tap = async (): Promise<void> => {
      pointer('pointerdown');
      pointer('pointerup');
      click(1);
      await flush();
    };

    // The final words come after the stop, before the end.
    await tap();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['hello wor', false]);
    await tap();
    FakeRecognition.last!.hear(['hello world', true]);
    FakeRecognition.last!.end();
    await flush();
    expect([box.value, composer.get().live]).toEqual(['hello world', '']);

    // No end within the stop wait: the words still changing are added as they are; what comes after changes nothing.
    await tap();
    const late = FakeRecognition.last!;

    late.listen();
    late.hear(['one two', false]);
    await tap();
    vi.advanceTimersByTime(STOP_WAIT_MS);
    await flush();
    expect([box.value, composer.get().live]).toEqual(['hello world one two', '']);
    late.hear(['one two', true]);
    late.fail('aborted');
    await flush();
    expect([box.value, composer.get().live]).toEqual(['hello world one two', '']);
    close();
  });

  it('ends a hold whose release never came at the next press, sending nothing and keeping its words, and the press works', async () => {
    const { mic, hold, pointer, click, box, sends, reports, problems, close } = start();

    hold();
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['fix the', true], ['login', false]);
    await flush();
    // No pointerup: the browser lost the release. Before the fix every later press of the mic did nothing. A second finger changes nothing.
    pointer('pointerdown', 0, 0, undefined, false);
    expect(problems).toEqual([]);
    pointer('pointerdown', 0, 0, undefined, true);
    pointer('pointerup');
    click(1);
    await flush();
    expect(problems.map(({ mic: name, problem, trace }) => [name, problem, /press-down/.test(trace), /fix|login/.test(trace)])).toEqual([['hold', 'lost-release', true, false]]);
    expect(sends).toEqual([]);
    expect(reports.map(({ cause }) => cause)).toEqual(['pointer-lost']);
    expect(box.value).toBe('fix the login');
    expect([FakeRecognition.made.length, FakeRecognition.last!.started, FakeRecognition.last!.stopped, mic().className]).toEqual([2, true, false, 'mic starting']);
    close();
  });

  it("sends nothing from an empty box that a draft takes only from its button, and stops dictation, on a hold's release", async () => {
    const { composer, hold, pointer, cover, close } = start();
    const sent: string[] = [];

    composer.drafts.register(
      { kind: 'new-work-item', label: 'First message', placeholder: () => '', button: () => ({ label: 'Start', title: 'Start' }), note: () => null, chips: () => null, cancel: () => null, dictates: true, emptyByButton: true, ready: () => true, send: async (_draft, text) => {
          sent.push(text);
          return { done: true };
        }, dropsOnLeave: false, opened: () => {}, fields: () => ({}), closed: () => {} },
      () => () => {},
    );
    cover('new:p');
    await flush();
    hold();
    FakeRecognition.last!.listen();
    await flush();
    pointer('pointerup');
    await flush();
    expect([sent, FakeRecognition.last!.aborted || FakeRecognition.last!.stopped]).toEqual([[], true]);
    close();
  });

  it('shows the cancel look slid clearly away, and released there sends nothing, keeps the words in the box and logs the press', async () => {
    const { mic, hold, pointer, type, box, sends, line, reports, close } = start();

    type('draft');
    hold(0, 0, 0);
    FakeRecognition.last!.hear(['scratch that', true], ['too', false]);
    pointer('pointermove', 100, 100);
    await flush();
    expect([mic().className, line()]).toEqual(['mic listening cancel', HOLD_KEEP]);
    expect(mic().querySelector('.codicon-close')).not.toBeNull();

    // Back over the mic, a release would send again.
    pointer('pointermove', 10, 10);
    await flush();
    expect(line()).toBe(null);
    pointer('pointermove', 100, 100);
    pointer('pointerup', 100, 100, 500);
    await flush();
    expect([box.value, sends, FakeRecognition.last!.aborted, line(), mic().className]).toEqual(['draft scratch that too', [], true, null, 'mic off']);
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft scratch that too');
    expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 500, movedPx: Math.hypot(100, 100), offPx: Math.hypot(100, 100) } }]);
    close();
  });

  it('sends the box when held while dictation is on, and slid away from, leaves dictation on as it was', async () => {
    const { mic, hold, pointer, click, box, sends, line, close } = start();

    click(0);
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['first part', true]);
    hold();
    await flush();
    expect([mic().className, line()]).toEqual(['mic listening held', null]);
    pointer('pointermove', 100, 100);
    pointer('pointerup', 100, 100);
    await flush();
    expect([sends, box.value, mic().className, line(), FakeRecognition.last!.stopped, FakeRecognition.last!.aborted]).toEqual([[], 'first part', 'mic listening', null, false, false]);

    FakeRecognition.last!.heardFrom(1, ['first part', true], ['and the rest', true]);
    hold();
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['first part and the rest']);
    expect([box.value, mic().className]).toEqual(['', 'mic off']);
    close();
  });

  it('stays held when the browser stops listening, and its release sends the box', async () => {
    const { mic, hold, pointer, sends, close } = start();

    hold();
    FakeRecognition.last!.hear(['open the logs', true]);
    FakeRecognition.last!.end();
    await flush();
    expect(mic().className).toBe('mic off held');
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the logs']);
    close();
  });

  it('ends a hold whose dictation stopped unasked, its words in the box with why, and its release sends nothing', async () => {
    const { mic, hold, pointer, box, sends, error, line, close } = start();

    hold();
    FakeRecognition.last!.hear(['keep this', true], ['too', false]);
    FakeRecognition.last!.fail('network');
    await flush();
    expect([box.value, error(), mic().className, line()]).toEqual(['keep this too', 'Dictation stopped: the browser could not reach its speech service.', 'mic off', null]);
    pointer('pointerup');
    await flush();
    expect([sends, FakeRecognition.made.length]).toEqual([[], 1]);
    close();
  });

  it('stops dictation a hold started when the browser takes the touch, keeping its words with why', async () => {
    const { pointer, box, sends, error, close } = start();

    pointer('pointerdown');
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeRecognition.last!.hear(['and more', false]);
    pointer('pointercancel');
    await flush();
    expect([box.value, error(), sends, FakeRecognition.last!.aborted]).toEqual(['and more', holdLost(HOLD_LOST.touch, false), [], true]);
    close();
  });

  it('keeps dictation on when the browser takes the touch before it is a hold, as iOS does as the microphone opens: a tap', async () => {
    const { pointer, mic, error, sends, reports, close } = start();

    pointer('pointerdown');
    pointer('pointercancel');
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeRecognition.last!.listen();
    await flush();
    expect([mic().className, error(), sends, reports, FakeRecognition.last!.aborted || FakeRecognition.last!.stopped]).toEqual(['mic listening', null, [], [], false]);

    // The next tap turns it off.
    pointer('pointerdown');
    pointer('pointerup');
    await flush();
    expect(FakeRecognition.last!.stopped).toBe(true);
    close();
  });

  it('sends nothing when released while the page is offline, and says the words stay in the box', async () => {
    const { hold, pointer, show, box, sends, error, close } = start();

    hold();
    FakeRecognition.last!.hear(['while offline', true]);
    show({ connected: false });
    pointer('pointerup');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'while offline', HOLD_OFFLINE]);
    close();
  });

  it('shows the cancel look at the threshold for a press slid away before it, and released there sends nothing', async () => {
    const { mic, pointer, box, sends, line, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['never mind', true]);
    pointer('pointermove', 100, 100);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect([mic().className, line()]).toEqual(['mic listening cancel', HOLD_KEEP]);
    pointer('pointerup', 100, 100);
    await flush();
    expect([sends, box.value]).toEqual([[], 'never mind']);
    close();
  });

  it('sends nothing when the session changed under the hold, its words left in the box with why', async () => {
    const { hold, pointer, show, box, sends, error, close } = start();

    hold();
    FakeRecognition.last!.hear(['for the first session', true]);
    show({ session: session({ id: 's2' }) });
    pointer('pointerup');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'for the first session', holdLost(HOLD_LOST.moved, false)]);
    close();
  });

  it('says the words stay in the box when released offline with only words still being heard', async () => {
    const { hold, pointer, show, box, sends, error, close } = start();

    hold();
    FakeRecognition.last!.hear(['still changing', false]);
    show({ connected: false });
    pointer('pointerup');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'still changing', HOLD_OFFLINE]);
    close();
  });

  it("logs the end of a hold's dictation as the hold's when the session stops taking messages under it", async () => {
    const { hold, show, reports, close } = start();

    hold();
    FakeRecognition.last!.hear(['words', false]);
    show({ session: session({ conversation: 'none' }) });
    await flush();
    expect(reports.map((one) => [one.mic, one.cause])).toEqual([['hold', 'no-messages']]);
    close();
  });

  it('ends the hold when the session stops taking messages, so a later press starts a new one', async () => {
    const { hold, pointer, show, box, sends, close } = start();

    hold();
    FakeRecognition.last!.hear(['first', true]);
    FakeRecognition.last!.end();
    show({ session: session({ conversation: 'none' }) });
    await flush();
    expect([document.querySelector('button.mic'), box.value]).toEqual([null, '']);

    show({ session: session() });
    await flush();
    expect(box.value).toBe('first');
    hold();
    FakeRecognition.last!.hear(['second', true]);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['first second']);
    close();
  });
});

describe('a composer tap that did nothing', () => {
  /** A draft in the conversation's place whose send `send` answers. */
  const draftKind = (send: DraftKindSpec['send']): DraftKindSpec =>
    ({ kind: 'new-work-item', label: 'First message', placeholder: () => '', button: () => ({ label: 'Start', title: 'Start' }), note: () => null, chips: () => null, cancel: () => null, dictates: true, ready: () => true, send, dropsOnLeave: false, opened: () => {}, fields: () => ({}), closed: () => {} }) as DraftKindSpec;
  const dead = (problems: ReadonlyArray<{ problem: string }>): string[] => problems.map((one) => one.problem).filter((one) => one.endsWith('-dead'));

  it('logs a Send tap while a send never answered, with its path, and nothing for the tap that sent', async () => {
    const { type, tapSend, problems, close } = start({ taps: true, hang: true });

    type('hello');
    tapSend();
    await flush();
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(dead(problems)).toEqual([]);

    tapSend();
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(problems).toEqual([{ mic: 'composer', problem: 'send-dead', trace: expect.stringMatching(/^ptr=touch mode=send disabled=1 why=sending:reply sendingMs=\d+ .*click=\d end=up /) }]);
    expect(problems[0]!.trace).not.toContain('hello');
    close();
  });

  it("logs a pointer's mic tap that a held hold-to-talk key refused", async () => {
    const { composer, pointer, click, problems, close } = start({ taps: true });

    expect(composer.micKey.down()).toBe(true);
    await flush();
    pointer('pointerdown', 20, 20);
    pointer('pointerup', 20, 20);
    click(1);
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(dead(problems)).toEqual(['mic-dead']);
    expect(problems.at(-1)!.trace).toMatch(/why=mic-pressed:tap:key .*\| .*press-refused:key/);
    close();
  });

  it('logs nothing for mic taps that start and stop dictation, or a Send that sends', async () => {
    const { pointer, click, type, tapSend, problems, close } = start({ taps: true });

    for (let i = 0; i < 2; i++) {
      pointer('pointerdown', 20, 20);
      pointer('pointerup', 20, 20);
      click(1);
      FakeRecognition.last!.listen();
      await flush();
      vi.advanceTimersByTime(TAP_WAIT_MS);
    }

    type('hello');
    tapSend();
    await flush();
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect(dead(problems)).toEqual([]);
    close();
  });

  it('logs nothing for a hold while dictation is on, released to send or slid away, nor for Stop', async () => {
    const { click, hold, pointer, show, type, tapSend, sends, problems, close } = start({ taps: true });

    click(0);
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['first part', true]);
    hold(20, 20);
    window.dispatchEvent(new Event('blur'));
    await flush();
    vi.advanceTimersByTime(TAP_WAIT_MS);

    click(0);
    FakeRecognition.last!.listen();
    hold(20, 20);
    pointer('pointermove', 100, 100);
    pointer('pointerup', 100, 100);
    await flush();
    vi.advanceTimersByTime(TAP_WAIT_MS);

    type('');
    show({ session: session({ state: 'running' }) });
    tapSend();
    await flush();
    vi.advanceTimersByTime(TAP_WAIT_MS);
    expect([dead(problems), sends.length]).toEqual([[], 0]);
    close();
  });

  for (const [phase, send] of [
    ['sending', () => new Promise(() => {})],
    ['unknown', async () => ({ unknown: 'No answer.' })],
  ] as const) {
    it(`logs a tap on a draft's button while the draft is ${phase}`, async () => {
      const { composer, cover, type, tapSend, problems, close } = start({ taps: true });

      composer.drafts.register(draftKind(send as DraftKindSpec['send']), () => () => {});
      cover('new:p');
      await flush();
      type('first');
      tapSend();
      await flush();
      vi.advanceTimersByTime(TAP_WAIT_MS);
      expect(dead(problems)).toEqual([]);

      tapSend();
      vi.advanceTimersByTime(TAP_WAIT_MS);
      expect(dead(problems)).toEqual(['send-dead']);
      expect(problems.at(-1)!.trace).toMatch(new RegExp(`mode=draft-new-work-item disabled=1 why=draft:${phase} sendingMs=- draftMs=\\d+ `));
      close();
    });
  }
});
