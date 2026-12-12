import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'preact';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { failureOf } from '../../connection/request.js';
import { mount } from '../../shell/island.js';
import { pageLayout } from '../../shell/pageLayout.js';
import { Store } from '../../shell/store.js';
import { toast } from '../../shell/toast.js';
import { FakeRecognition } from '../../test/fakeRecognition.js';
import { scope, sendAnswer, session } from '../../test/pageFixtures.js';
import { composerFeature } from '../composerFeature.js';
import { MicGroup, RESUMED, speechRecognition, STOP_WAIT_MS } from '../dictation.js';
import type { DictationEnd } from '../dictation.js';
import { HOLD_BELOW, HOLD_CANCEL, HOLD_KEPT, HOLD_LISTENING, HOLD_NAME, HOLD_NAME_BOX, HOLD_WHY, holdToTalk } from '../holdToTalk.js';
import { HOLD_CANCEL_PX, HOLD_KEEP, HOLD_LOST, HOLD_PRESS_MS, holdLost, KEY_CANCEL_HINT } from '../pressHold.js';
import { MIC_KEY_SEND } from '../voiceControls.js';
import type { PressEnd } from '../pageVoice.js';
import { pageKey } from '../../test/pageKeys.js';

// Immediates, not timer turns: a timer turn takes about 15 ms on Windows, and many times that on a busy machine.
const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};
const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

interface Shown {
  readonly connected: boolean;
  readonly scope: typeof scope | null;
  readonly session: SessionView | null;
}

interface Options {
  /** `web.holdToTalk`. */
  on?: boolean;
  /** Whether the device has a touch screen. */
  touch?: boolean;
  /** Whether the browser has speech recognition. */
  recognition?: boolean;
  /** A send's answer: taken unless it names a failure, or held until the test gives it. */
  send?: { fail: [status: number, error: string] } | 'held' | null;
  /** Whether the composer shows, as on the Chat tab, so a hold dictates into its box; otherwise another tab folds it away. */
  composerShown?: boolean;
  /** Whether the page has the phone's layout, whose Chat tab hides the button; otherwise a wider one. */
  phone?: boolean;
  /** `web.holdToTalkKey`. */
  key?: string;
}

/**
 * The hold-to-talk button over a real composer, which sends its words: the session and the connection in the test's slices, the button drawn
 * again on each change of them, of the setting and of the composer, as the page's tree draws it. Each send is recorded.
 */
function start(patch: Partial<Shown> = {}, { on = true, touch = true, recognition = true, send = null, composerShown = false, phone = true, key = 'Ctrl+Space' }: Options = {}) {
  if (recognition) {
    (window as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
  }

  const composerHost = document.createElement('div');

  // The page's composer host, whose box the hold-to-talk key works in.
  composerHost.id = 'composer';
  const holdHost = document.createElement('div');
  const toastHost = document.createElement('div');
  const closing = new AbortController();
  const store = new Store();
  const initial: Shown = { connected: true, scope, session: session(), ...patch };
  const shown = store.own<'shown', Shown>('shown', initial);
  const setting = store.own<'setting', { on: boolean }>('setting', { on });
  const toastBox = toast(toastHost);
  const sends: Array<Record<string, unknown>> = [];
  const reports: Array<{ mic: string; cause: string; press: PressEnd | undefined }> = [];
  const held: Array<() => void> = [];
  let ops = 0;
  let ends = 0;
  let covered: string | null = null;
  let away = false;
  const route = (declared: { path: string }, body: Record<string, unknown>) => {
    const name = declared.path.slice(declared.path.lastIndexOf('/') + 1);

    if (name !== 'send') {
      return Promise.resolve({ failed: { status: 404, body: { error: `No answer for ${name}.` }, failure: failureOf(404) } });
    }

    sends.push(body);

    if (send === 'held') {
      return new Promise((resolve) => held.push(() => resolve({ value: sendAnswer(`m${sends.length}`) })));
    }

    return Promise.resolve(send === null ? { value: sendAnswer(`m${sends.length}`) } : { failed: { status: send.fail[0], body: { error: send.fail[1] }, failure: failureOf(send.fail[0]) } });
  };
  let onPhone = phone;
  let chat = composerShown;
  /** Whether the History and Artifacts column is maximized over the conversation, its composer too. */
  let maximized = false;
  const layout = pageLayout(store, document.createElement('div'), { wanted: () => 1 }, () => onPhone);
  const media = { matches: touch, changed: [] as Array<() => void> };
  /** A session the page has taken but not drawn yet. */
  let undrawn: SessionView | null | undefined;
  const session_ = { scope: () => shown.get().scope, session: () => (undrawn === undefined ? shown.get().session : undrawn), subscribe: shown.subscribe as never };
  const composer = composerFeature(
    {
      store,
      host: composerHost,
      server: {
        requests: { ...timers, fetch: vi.fn() },
        callRoute: ((declared: { path: string }, input: Record<string, unknown>) => route(declared, input)) as never,
        callRetrying: ((declared: { path: string }, build: () => Record<string, unknown>) => route(declared, build())) as never,
        newOp: () => `op-${++ops}`,
      },
      signal: closing.signal,
      voice: { mics: new MicGroup(), microphone: null, report: (mic: string, end: DictationEnd, press?: PressEnd) => void reports.push({ mic, cause: end.cause, press }) },
    },
    {
      session: session_,
      connection: { connected: () => shown.get().connected, key: () => pageKey('pk'), state: () => 'live', check: () => {}, subscribe: (listener) => shown.subscribe(() => listener()) },
      selection: { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1, placeholder: () => null, subscribe: () => () => {} },
      layout,
      tabs: { homeShown: () => chat && !maximized, homeChosen: () => chat, showHome: () => {} },
      cards: { chip: () => ({ count: 0, hidden: true, go: () => {} }), subscribe: () => () => {} },
      parts: () => ({ links: { pool: { row: () => null } } }),
    },
  );
  const hold = holdToTalk(
    {
      store,
      Recognition: speechRecognition(window),
      touch: { get matches() { return media.matches; }, addEventListener: ((_type: string, listener: () => void) => media.changed.push(listener)) as never },
      signal: closing.signal,
    },
    { settings: { holdToTalk: () => setting.get().on, holdToTalkKey: () => key }, session: session_, composer, layout, connection: { connected: () => shown.get().connected }, conversation: { toEnd: () => void ends++ }, tabs: { homeChosen: () => chat }, away: () => away },
  );
  const draw = (): void => mount(holdHost, h(hold.Button, { covered }));

  for (const one of [shown, setting, composer, composer.newDraft]) one.subscribe(draw);
  document.body.append(composerHost, holdHost);
  draw();

  const box = composerHost.querySelector('textarea')!;
  const button = (): HTMLButtonElement | null => holdHost.querySelector<HTMLButtonElement>('button.hold-talk');
  /**
   * A pointer event on the button at (x, y) at `at` ms; the round button's box is jsdom's empty one at (0, 0) unless the test places it, so a
   * point more than `HOLD_CANCEL_PX` from both it and the press is clearly away.
   */
  const pointer = (type: string, x = 0, y = 0, pointerId = 1, at?: number): boolean => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });

    Object.defineProperty(event, 'pointerId', { value: pointerId });
    if (at !== undefined) Object.defineProperty(event, 'timeStamp', { value: at });
    return button()!.dispatchEvent(event);
  };
  /** Places the round button as a circle of `size` px centred at (x, y). */
  const placeDisc = (x: number, y: number, size: number): void => {
    vi.spyOn(button()!.querySelector('.hold-talk-disc')!, 'getBoundingClientRect').mockReturnValue({ left: x - size / 2, right: x + size / 2, top: y - size / 2, bottom: y + size / 2, width: size, height: size, x: x - size / 2, y: y - size / 2, toJSON: () => ({}) });
  };

  return {
    hold,
    composer,
    box,
    sends,
    /** Answers the oldest send held. */
    answer: (): void => held.shift()!(),
    button,
    pointer,
    placeDisc,
    /** Each dictation end logged: its mic, its cause and the press that ended it. */
    reports,
    toastBox,
    /** The line beside the button, or null. */
    line: (): HTMLElement | null => holdHost.querySelector<HTMLElement>('.hold-talk-line'),
    /** The italic words that may still change on the line, or null. */
    live: (): string | null => holdHost.querySelector('.hold-talk-live')?.textContent ?? null,
    ends: () => ends,
    show: (change: Partial<Shown>): void => shown.set({ ...shown.get(), ...change }),
    turn: (value: boolean): void => setting.set({ on: value }),
    /** The device gains or loses its touch screen, as a tablet's keyboard cover does. */
    touch: (value: boolean): void => {
      media.matches = value;
      for (const one of media.changed) one();
    },
    /** The page takes another session before it draws again. */
    takeUndrawn: (next: SessionView | null): void => {
      undrawn = next;
    },
    /** The Chat tab, whose composer shows, or another tab is chosen. */
    chatTab: (value: boolean): void => {
      chat = value;
      draw();
    },
    /** The column is maximized over the conversation, or restored. */
    maximize: (value: boolean): void => {
      maximized = value;
      draw();
    },
    /** The page takes the phone's layout or a wider one. */
    phoneLayout: (value: boolean): void => {
      onPhone = value;
      draw();
    },
    /** Another work item opening over the one shown, with why, or none. */
    cover: (value: string | null): void => {
      covered = value;
      draw();
    },
    /** Settings, Task Manager or a pool ticket takes the work item's place, or leaves it. */
    away: (value: boolean): void => {
      away = value;
      draw();
    },
    /** The phone's list is chosen over the work item, as by Back, or the work item again. */
    list: (value: boolean): void => {
      layout.chooseList(value);
      draw();
    },
    /** Whether the page leaves room for the button. */
    present: (): boolean => hold.present(),
    type: (text: string): void => {
      box.value = text;
      box.dispatchEvent(new Event('input'));
    },
    mic: () => composerHost.querySelector<HTMLButtonElement>('button.mic')!,
    send: () => composerHost.querySelector<HTMLButtonElement>('button.send')!,
    error: (): string | null => (toastBox.current()?.tone === 'warning' ? toastBox.current()!.text : null),
    close: () => {
      closing.abort();
      toastBox.close();
      composerHost.remove();
      holdHost.remove();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (document as { visibilityState?: unknown }).visibilityState;
  FakeRecognition.made = [];
});

describe('the hold-to-talk button', () => {
  it('shows with the setting on, on a touch screen with speech recognition, and takes a hold while the work item shown has a session that takes a message', async () => {
    const { button, show, turn, touch, close } = start();

    expect(button()!.getAttribute('aria-label')).toBe(HOLD_NAME);
    expect(button()!.getAttribute('title')).toBe(HOLD_NAME);
    expect(button()!.getAttribute('aria-disabled')).toBeNull();
    expect(button()!.getAttribute('aria-description')).toBeNull();
    expect(button()!.className).toBe('hold-talk idle off');

    // A Claude session that stopped takes a message, which resumes it.
    show({ session: session({ state: 'ended', conversation: 'full' }) });
    expect(button()!.className).toBe('hold-talk idle off');

    for (const [why, hide, back] of [
      ['the setting off', () => turn(false), () => turn(true)],
      ['no touch screen', () => touch(false), () => touch(true)],
    ] as Array<[string, () => void, () => void]>) {
      hide();
      await flush();
      expect(button(), why).toBeNull();
      back();
      await flush();
      expect(button(), why).not.toBeNull();
    }

    close();
  });

  it('stays in its corner, dimmed, with why, while it cannot take a hold, and a press says why instead of listening', async () => {
    const { button, pointer, show, cover, mic, error, sends, close } = start();
    const cases: Array<[string, () => void, () => void]> = [
      [HOLD_WHY.offline, () => show({ connected: false }), () => show({ connected: true })],
      [HOLD_WHY.noSession, () => show({ session: null }), () => show({ session: session() })],
      [HOLD_WHY.noMessage, () => show({ session: session({ state: 'ended', conversation: 'none' }) }), () => show({ session: session() })],
      [HOLD_WHY.noMessage, () => show({ session: session({ conversation: 'read-only' }) }), () => show({ session: session() })],
      [HOLD_WHY.opening, () => cover(HOLD_WHY.opening), () => cover(null)],
      [
        HOLD_WHY.composerMic,
        () => mic().click(),
        () => {
          mic().click();
          FakeRecognition.last!.end();
        },
      ],
    ];

    for (const [why, block, back] of cases) {
      block();
      await flush();
      expect(button()!.className, why).toBe('hold-talk unavailable off');
      expect(button()!.getAttribute('aria-disabled'), why).toBe('true');
      expect(button()!.getAttribute('title'), why).toBe(why);
      expect(button()!.getAttribute('aria-description'), why).toBe(why);
      // The composer shows under every tab while its mic is on, so a hold then would go into its box.
      expect(button()!.getAttribute('aria-label'), why).toBe(why === HOLD_WHY.composerMic ? HOLD_NAME_BOX : HOLD_NAME);

      const made = FakeRecognition.made.length;

      expect(pointer('pointerdown'), why).toBe(false);
      pointer('pointerup');
      await flush();
      expect(FakeRecognition.made, why).toHaveLength(made);
      expect(error(), why).toBe(why);
      back();
      await flush();
      expect(button()!.className, why).toBe('hold-talk idle off');
    }

    // The composer's dictation, its last words not yet in.
    mic().click();
    FakeRecognition.last!.hear(['still', false]);
    mic().click();
    await flush();
    expect(button()!.getAttribute('title')).toBe(HOLD_WHY.composerWords);
    FakeRecognition.last!.end();
    await flush();
    expect(button()!.className).toBe('hold-talk idle off');
    expect(sends).toEqual([]);
    close();
  });

  it('shows only while a work item is in view: not on the phone\'s list, with no work item shown, or under Settings, Task Manager or a pool ticket, at every layout', async () => {
    const { button, present, show, away, list, phoneLayout, close } = start();
    const views: Array<[string, () => void, () => void]> = [
      ["the phone's list", () => list(true), () => list(false)],
      ['no work item', () => show({ scope: null }), () => show({ scope })],
      ['Settings, Task Manager or a pool ticket', () => away(true), () => away(false)],
    ];

    for (const phone of [true, false]) {
      phoneLayout(phone);

      for (const [view, leave, back] of views) {
        // The phone's list is chosen only on a phone.
        if (!phone && view === "the phone's list") continue;

        leave();
        await flush();
        expect([button(), present()], `${view}, phone ${phone}`).toEqual([null, false]);
        back();
        await flush();
        expect([button()?.className, present()], `${view}, phone ${phone}`).toEqual(['hold-talk idle off', true]);
      }
    }

    close();
  });

  it('does not show where the browser has no speech recognition or the device no touch screen', () => {
    const none = start({}, { recognition: false });

    expect(none.button()).toBeNull();
    none.close();

    const mouse = start({}, { touch: false });

    expect(mouse.button()).toBeNull();
    mouse.close();
  });

  it('listens while held, shows the words on its line with those that may still change in italics, and on release sends only them, once, when they are final', async () => {
    const { pointer, button, line, live, sends, type, box, ends, close } = start();

    type('a draft I am typing');
    expect(pointer('pointerdown')).toBe(false);
    await flush();

    const recognition = FakeRecognition.last!;

    expect(recognition.started).toBe(true);
    expect(button()!.className).toBe('hold-talk held starting');
    expect(line()!.textContent).toBe(HOLD_LISTENING);

    recognition.listen();
    recognition.hear(['check the', false]);
    await flush();
    expect(button()!.className).toBe('hold-talk held listening');
    expect([line()!.textContent, live()]).toEqual(['check the', 'check the']);

    recognition.hear(['check the logs', true], ['and the', false]);
    await flush();
    expect([line()!.textContent, live()]).toEqual(['check the logs and the', ' and the']);

    pointer('pointerup');
    await flush();
    expect(recognition.stopped).toBe(true);
    // Nothing goes until the last words are final.
    expect(sends).toEqual([]);

    recognition.heardFrom(1, ['check the logs', true], ['and the tests', true]);
    recognition.end();
    await flush();
    expect(sends).toMatchObject([{ sessionId: 's', launch: 'L', text: 'check the logs and the tests', dictated: true }]);
    expect(sends[0]!['command']).toBeUndefined();
    expect(ends()).toBe(1);
    expect(line()).toBeNull();
    expect(button()!.className).toBe('hold-talk idle off');
    // The draft stays as it was typed.
    expect(box.value).toBe('a draft I am typing');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 1: 'a draft I am typing' });
    close();
  });

  it('sends the words still changing when the browser does not end the recognition within the stop wait', async () => {
    vi.useFakeTimers();
    const { pointer, sends, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['run the', false]);
    pointer('pointerup');
    await vi.advanceTimersByTimeAsync(STOP_WAIT_MS - 1);
    expect(sends).toEqual([]);
    vi.advanceTimersByTime(1);
    await vi.runAllTimersAsync();
    expect(sends.map((one) => one['text'])).toEqual(['run the']);
    expect(FakeRecognition.last!.aborted).toBe(true);
    close();
  });

  it('shows the cancel look while the finger is off the button, and sends nothing when it is released there', async () => {
    const { pointer, button, line, sends, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['delete everything', true]);
    pointer('pointermove', 200, 0);
    await flush();
    expect(button()!.className).toContain('cancel');
    expect(button()!.querySelector('.codicon-close')).not.toBeNull();
    expect(line()!.className).toBe('hold-talk-line cancel');
    expect(line()!.textContent).toBe(HOLD_CANCEL);

    // Back on the button, the words show again.
    pointer('pointermove', 5, 5);
    await flush();
    expect(line()!.textContent).toBe('delete everything');

    pointer('pointermove', 0, 200);
    pointer('pointerup', 0, 200);
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(line()).toBeNull();
    close();
  });

  it('keeps holding while the finger rolls or drifts up to about a button width, and sends on its release there', async () => {
    const { pointer, button, line, sends, reports, close } = start();
    const drift = HOLD_CANCEL_PX - 5;

    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the logs', true]);
    pointer('pointermove', drift, 0);
    pointer('pointermove', 0, drift);
    await flush();
    expect([button()!.className, line()!.textContent]).toEqual(['hold-talk held listening', 'open the logs']);
    pointer('pointerup', 0, drift);
    FakeRecognition.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the logs']);
    // A release that sends carries no press in the log.
    expect(reports).toEqual([{ mic: 'hold', cause: 'stop', press: undefined }]);
    close();
  });

  it("takes a press anywhere in its zone, cancels only once the finger is clearly away from both the press and the button's middle, and logs the press", async () => {
    const { pointer, placeDisc, button, line, sends, reports, close } = start();

    // A 72 px button whose middle is at (500, 500), pressed 50 px right of its middle, off the circle but in the zone.
    placeDisc(500, 500, 72);
    pointer('pointerdown', 550, 500, 1, 1_000);
    FakeRecognition.last!.hear(['never mind', true]);
    // Over the button's middle, but 86 px from the press: still held.
    pointer('pointermove', 500, 430);
    await flush();
    expect(line()!.textContent).toBe('never mind');
    // 100 px from the middle, 112 px from the press: clearly away.
    pointer('pointermove', 500, 400);
    await flush();
    expect([button()!.className, line()!.textContent]).toEqual(['hold-talk cancel listening', HOLD_CANCEL]);
    pointer('pointerup', 500, 400, 1, 1_940);
    await flush();
    expect(sends).toEqual([]);
    // The press lasted 940 ms, the finger moved 112 px and was 64 px off the circle's edge.
    expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 940, movedPx: Math.hypot(50, 100), offPx: 64 } }]);
    close();
  });

  it('shows that the hold started before the next frame: held, listening, with its line', async () => {
    const { pointer, button, line, close } = start();

    pointer('pointerdown');
    // Only microtasks run: no timer or frame.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect([button()!.className, button()!.getAttribute('aria-pressed'), line()!.textContent]).toEqual(['hold-talk held starting', 'true', HOLD_LISTENING]);
    close();
  });

  it("keeps the press from the browser's own touch handling and press-and-hold menu, and logs where the finger was when the browser took the touch", async () => {
    const { pointer, placeDisc, reports, close } = start();

    placeDisc(0, 0, 72);
    // The press's default (focus, selection, scrolling) is prevented, and so is Windows' press-and-hold right click.
    expect(pointer('pointerdown', 10, 0, 1, 100)).toBe(false);
    expect(pointer('contextmenu', 10, 0)).toBe(false);
    pointer('pointermove', 30, 40);
    // A cancelled pointer's own point says nothing: the log takes the last one seen.
    pointer('pointercancel', 0, 0, 1, 700);
    await flush();
    expect(reports).toEqual([{ mic: 'hold', cause: 'pointer-cancel', press: { ms: 600, movedPx: Math.hypot(20, 40), offPx: 50 - 36 } }]);
    close();
  });

  it('sends nothing for a hold that heard nothing, or one the browser took for a gesture, whose words go below the draft with why', async () => {
    const { pointer, sends, box, error, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.listen();
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(error()).toBeNull();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['scroll', true], ['down', false]);
    pointer('pointercancel');
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('scroll down');
    expect(error()).toBe(holdLost(HOLD_LOST.touch, true));

    // With no words, it says only why.
    pointer('pointerdown');
    pointer('pointercancel');
    await flush();
    expect(error()).toBe('Dictation stopped: the browser took the touch.');
    close();
  });

  it('keeps the words of a recognition the browser ended while held, and sends them on release', async () => {
    const { pointer, line, sends, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the', false]);
    FakeRecognition.last!.end();
    await flush();
    expect(line()!.textContent).toBe('open the');
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the']);
    close();
  });

  it('puts the words of a recognition that failed below the draft, those still changing too, and says why', async () => {
    const { pointer, sends, box, error, close } = start();

    // Failed while held.
    pointer('pointerdown');
    FakeRecognition.last!.hear(['fix it', true], ['now', false]);
    FakeRecognition.last!.fail('network');
    await flush();
    pointer('pointerup');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('fix it now');
    expect(error()).toBe(`Dictation stopped: the browser could not reach its speech service. ${HOLD_BELOW}`);

    // Failed after the release, while its last words were awaited.
    pointer('pointerdown');
    FakeRecognition.last!.hear(['and this', true]);
    pointer('pointerup');
    FakeRecognition.last!.fail('network');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('fix it now\n\nand this');

    // Failed with no words: only why.
    pointer('pointerdown');
    FakeRecognition.last!.fail('no-speech');
    await flush();
    pointer('pointerup');
    await flush();
    expect(error()).toBe('Dictation stopped: the browser heard no speech.');
    close();
  });

  it('goes on listening while held after the speech service dropped, in Edge, says it reconnected, logs the drop and sends every word once', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0');
    const { pointer, toastBox, sends, reports, error, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the', true], ['logs', false]);
    FakeRecognition.last!.fail('network');
    await flush();
    expect(FakeRecognition.made).toHaveLength(2);
    expect(toastBox.current()).toMatchObject({ text: RESUMED, tone: 'info' });
    expect(error()).toBeNull();
    expect(reports).toEqual([{ mic: 'hold', cause: 'error:network', press: undefined }]);
    FakeRecognition.last!.hear(['now', true]);
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the logs now']);
    expect(reports.map((one) => one.cause)).toEqual(['error:network', 'stop']);
    close();
  });

  it('says why the browser stopped listening while held, and still sends the words on release', async () => {
    const { pointer, sends, error, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the', true]);
    FakeRecognition.last!.end();
    await flush();
    expect(error()).toMatch(/^Dictation stopped: the browser (stopped listening after a pause|ended dictation after \d+ seconds?)\.$/);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the']);
    close();
  });

  it('starts no hold until the last one was answered, so the same words twice are two messages', async () => {
    const { pointer, sends, answer, button, close } = start({}, { send: 'held' });
    const say = async (): Promise<void> => {
      pointer('pointerdown');
      FakeRecognition.last?.hear(['continue', true]);
      pointer('pointerup');
      FakeRecognition.last?.end();
      await flush();
    };

    await say();
    expect(button()!.getAttribute('aria-busy')).toBe('true');
    const made = FakeRecognition.made.length;

    pointer('pointerdown');
    expect(FakeRecognition.made).toHaveLength(made);
    pointer('pointerup');
    answer();
    await flush();
    expect(button()!.getAttribute('aria-busy')).toBeNull();
    await say();
    answer();
    await flush();
    expect(sends.map((one) => [one['text'], one['opId']])).toEqual([
      ['continue', 'op-1'],
      ['continue', 'op-2'],
    ]);
    close();
  });

  it('ends a hold whose button lost the pointer before its release, its words below the draft', async () => {
    const { pointer, sends, button, box, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['lost', true]);
    pointer('lostpointercapture');
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(button()!.className).toBe('hold-talk idle off');
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('lost');
    close();
  });

  it('ignores a second finger while one holds it', async () => {
    const { pointer, sends, close } = start();

    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 0, 0, 2);
    expect(FakeRecognition.made).toHaveLength(1);
    FakeRecognition.last!.hear(['one', true]);
    pointer('pointerup', 0, 0, 2);
    pointer('pointerup', 0, 0, 1);
    FakeRecognition.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['one']);
    close();
  });

  it('ends a hold when the work item or its session changes, the session stops taking messages or the work item leaves the view, and puts its words below that work item\'s draft', async () => {
    const { pointer, show, cover, away, list, sends, button, box, type, error, close } = start();
    const changes: Array<[string, () => void, () => void]> = [
      ['another work item', () => show({ scope: { ...scope, workItemId: 2 } }), () => show({ scope })],
      ['another session', () => show({ session: session({ id: 's2' }) }), () => show({ session: session() })],
      ['no message taken', () => show({ session: session({ conversation: 'none' }) }), () => show({ session: session() })],
      ['offline', () => show({ connected: false }), () => show({ connected: true })],
      ['another work item opening', () => cover(HOLD_WHY.opening), () => cover(null)],
      ['Settings, Task Manager or a pool ticket', () => away(true), () => away(false)],
      ["the phone's list", () => list(true), () => list(false)],
    ];

    type('draft');

    for (const [why, change, back] of changes) {
      pointer('pointerdown');
      FakeRecognition.last!.hear(['send this', true], ['now', false]);
      change();
      await flush();
      expect(FakeRecognition.last!.aborted, why).toBe(true);
      back();
      await flush();
      pointer('pointerup');
      FakeRecognition.last!.end();
      await flush();
      expect(sends, why).toEqual([]);
      expect(button()!.className, why).toBe('hold-talk idle off');
      // The words heard so far, those still changing too, go below the hold's own work item's draft, as dictated, with why.
      expect(box.value, why).toBe('draft\n\nsend this now');
      expect(error(), why).toBe(why === 'offline' ? holdLost(HOLD_LOST.offline, true) : HOLD_KEPT);
      type('draft');
    }

    // Released, it waits for the last words; the work item changing meanwhile sends nothing, and they go below its draft too.
    pointer('pointerdown');
    FakeRecognition.last!.hear(['send this', true]);
    pointer('pointerup');
    show({ scope: { ...scope, workItemId: 2 } });
    await flush();
    FakeRecognition.last!.end();
    await flush();
    show({ scope });
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('draft\n\nsend this');
    close();
  });

  it("keeps a lost hold's words in its work item's draft when that work item's typed message is still on its way", async () => {
    const { pointer, show, type, composer, sends, answer, close } = start({}, { send: 'held' });

    type('typed message');
    document.querySelector<HTMLButtonElement>('button.send')!.click();
    await flush();
    pointer('pointerdown');
    FakeRecognition.last!.hear(['spoken', true]);
    show({ scope: { ...scope, workItemId: 2 } });
    await flush();
    answer();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['typed message']);
    // The typed message, taken, empties the draft; the hold's words then go into it.
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('spoken');
    expect(composer.get().workItemId).toBe('2');
    close();
  });

  it("keeps a lost hold's words in its work item's own draft, not in New session in this work item…'s", async () => {
    const { pointer, type, box, composer, sends, close } = start();

    type('draft');
    pointer('pointerdown');
    FakeRecognition.last!.hear(['spoken', true]);
    composer.newSession();
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(sends).toEqual([]);
    expect(box.value).toBe('');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft\n\nspoken');
    close();
  });

  it('ends a hold when the page is hidden, its words below the draft, with why', async () => {
    const { pointer, sends, box, error, close } = start();

    pointer('pointerdown');
    FakeRecognition.last!.hear(['send this', true]);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(FakeRecognition.last!.aborted).toBe(true);
    delete (document as { visibilityState?: unknown }).visibilityState;
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('send this');
    expect(error()).toBe(holdLost(HOLD_LOST.hidden, true));
    close();
  });

  it("is dimmed while the composer's mic is on, and a hold ends when the composer's mic starts, its words below the draft", async () => {
    const { pointer, button, mic, sends, box, close } = start();

    mic().click();
    await flush();
    expect(button()!.className).toBe('hold-talk unavailable off');
    mic().click();
    FakeRecognition.last!.end();
    await flush();
    expect(button()!.className).toBe('hold-talk idle off');

    pointer('pointerdown');
    const held = FakeRecognition.last!;

    held.hear(['from the button', true]);
    // A second finger on the composer's mic.
    mic().click();
    await flush();
    expect(held.aborted).toBe(true);
    expect(button()!.className).toBe('hold-talk unavailable off');
    held.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('from the button');

    // Released and finishing, the mic starting drops it at once, before the page draws again.
    mic().click();
    FakeRecognition.last!.end();
    await flush();
    pointer('pointerdown');
    const finishing = FakeRecognition.last!;

    finishing.hear(['too late', true]);
    pointer('pointerup');
    mic().click();
    finishing.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('from the button\n\ntoo late');
    close();
  });

  it("listens alone: a hold finishes the page's other mics, and another mic starting ends the hold, its words below the draft", async () => {
    const { pointer, composer, sends, box, error, close } = start();
    const card = vi.fn();
    const finishCard = (): void => card();

    composer.voice.mics.join(finishCard);
    pointer('pointerdown');
    expect(card).toHaveBeenCalledTimes(1);

    const held = FakeRecognition.last!;

    held.hear(['for the card', false]);
    // The card's mic starts.
    composer.voice.mics.claim(finishCard);
    await flush();
    expect(held.aborted).toBe(true);
    pointer('pointerup');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('for the card');
    expect(error()).toBe(holdLost(HOLD_LOST.otherMic, true));
    close();
  });

  it("does not show over the phone's Chat tab, whose composer has its own mic, and shows on its other tabs and wider", async () => {
    const { button, chatTab, phoneLayout, close } = start({}, { composerShown: true });

    expect(button()).toBe(null);
    chatTab(false);
    expect(button()?.className).toBe('hold-talk idle off');
    chatTab(true);
    phoneLayout(false);
    expect(button()?.className).toBe('hold-talk idle off');
    close();
  });

  it("ends a hold when the phone's Chat tab takes its place, as when the conversation changes, its words below the draft", async () => {
    const { pointer, type, box, sends, error, button, chatTab, close } = start();

    type('draft');
    pointer('pointerdown');
    FakeRecognition.last!.hear(['open the', true], ['logs', false]);
    chatTab(true);
    await flush();
    expect([button(), FakeRecognition.last!.aborted, box.value, error(), sends]).toEqual([null, true, 'draft\n\nopen the logs', HOLD_KEPT, []]);
    close();
  });

  describe('while the composer shows', () => {
    it('uses its own line, not the box, while the maximized column covers the composer, and never shows the composer', async () => {
      const { pointer, type, box, line, sends, composer, button, maximize, close } = start({}, { composerShown: true, phone: false });

      type('draft');
      maximize(true);
      expect([composer.hidden(), button()!.getAttribute('aria-label')]).toEqual([true, HOLD_NAME]);
      pointer('pointerdown');
      FakeRecognition.last!.listen();
      FakeRecognition.last!.hear(['open the logs', true]);
      await flush();
      expect([composer.dictating(), composer.hidden(), line()!.textContent, box.value]).toEqual([false, true, 'open the logs', 'draft']);
      pointer('pointerup');
      FakeRecognition.last!.end();
      await flush();
      expect([sends.map((one) => one['text']), box.value, composer.hidden()]).toEqual([['open the logs'], 'draft', true]);

      // Restored, the composer shows, and a hold goes into its box again.
      maximize(false);
      expect([composer.hidden(), button()!.getAttribute('aria-label')]).toEqual([false, HOLD_NAME_BOX]);
      close();
    });

    it("waits while the composer's mic is held, after the browser stopped listening too, so only the mic's release sends the box", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { pointer, mic, box, sends, button, toastBox, close } = start({}, { composerShown: true, phone: false });
      const press = (type: string): void => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });

        Object.defineProperty(event, 'pointerId', { value: 7 });
        mic().dispatchEvent(event);
      };

      press('pointerdown');
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      FakeRecognition.last!.hear(['open the logs', true]);
      FakeRecognition.last!.end();
      await flush();
      expect(button()!.getAttribute('aria-disabled')).toBe('true');
      pointer('pointerdown', 0, 0, 1);
      await flush();
      expect([FakeRecognition.made.length, toastBox.current()?.text]).toEqual([1, HOLD_WHY.composerMic]);
      pointer('pointerup', 0, 0, 1);
      press('pointerup');
      await flush();
      expect([sends.map((one) => one['text']), box.value, button()!.getAttribute('aria-disabled')]).toEqual([['open the logs'], '', null]);
      close();
    });

    it('dictates into the box as its mic does, and on release sends the whole box, the words still being heard as they are', async () => {
      const { pointer, type, box, line, sends, mic, button, close } = start({}, { composerShown: true, phone: false });
      const live = () => document.querySelector<HTMLElement>('.live-words')!;

      type('draft');
      pointer('pointerdown');
      FakeRecognition.last!.listen();
      await flush();
      expect([mic().getAttribute('aria-pressed'), button()!.className]).toEqual(['true', 'hold-talk held listening']);
      FakeRecognition.last!.hear(['fix the', true], ['login', false]);
      await flush();
      expect([box.value, live().textContent, line()]).toEqual(['draft fix the', 'login', null]);
      pointer('pointerup');
      await flush();
      expect(sends.map((one) => [one['text'], one['dictated']])).toEqual([['draft fix the login', true]]);
      expect([box.value, FakeRecognition.last!.aborted, button()!.className]).toEqual(['', true, 'hold-talk idle off']);
      close();
    });

    it('says so in its name, and when slid away sends nothing and leaves its words in the box to edit, those still being heard as they are', async () => {
      const { pointer, type, box, sends, button, line, reports, close } = start({}, { composerShown: true, phone: false });

      expect([button()!.getAttribute('aria-label'), button()!.getAttribute('title')]).toEqual([HOLD_NAME_BOX, HOLD_NAME_BOX]);
      type('draft');
      pointer('pointerdown', 0, 0, 1, 0);
      FakeRecognition.last!.hear(['scratch that', true], ['too', false]);
      pointer('pointermove', 100, 100);
      await flush();
      // Its line shows only what a release there does.
      expect([button()!.className, line()!.textContent]).toEqual(['hold-talk cancel listening', HOLD_KEEP]);
      pointer('pointerup', 100, 100, 1, 500);
      await flush();
      expect([box.value, sends, FakeRecognition.last!.aborted, line()]).toEqual(['draft scratch that too', [], true, null]);
      expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft scratch that too');
      expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 500, movedPx: Math.hypot(100, 100), offPx: Math.hypot(100, 100) } }]);
      close();
    });

    it('leaves its words in the box with why when it ends unasked, and sends nothing on release', async () => {
      const { pointer, box, sends, error, button, close } = start({}, { composerShown: true, phone: false });

      pointer('pointerdown');
      FakeRecognition.last!.hear(['keep this', true], ['too', false]);
      FakeRecognition.last!.fail('network');
      await flush();
      expect([box.value, error(), button()!.className]).toEqual(['keep this too', 'Dictation stopped: the browser could not reach its speech service.', 'hold-talk idle off']);
      pointer('pointerup');
      await flush();
      expect(sends).toEqual([]);

      // The browser taking the touch.
      pointer('pointerdown');
      FakeRecognition.last!.hear(['and more', false]);
      pointer('pointercancel');
      await flush();
      expect([box.value, error()]).toEqual(['keep this too and more', holdLost(HOLD_LOST.touch, false)]);
      close();
    });

    it('sends nothing when the session changed under the hold before the page drew it, its words left in the box', async () => {
      const { pointer, type, box, sends, error, takeUndrawn, close } = start({}, { composerShown: true, phone: false });

      type('draft');
      pointer('pointerdown');
      FakeRecognition.last!.hear(['hello', true]);
      takeUndrawn(session({ id: 's2' }));
      pointer('pointerup');
      await flush();
      expect([sends, box.value, error()]).toEqual([[], 'draft hello', holdLost(HOLD_LOST.moved, false)]);
      close();
    });

    it("finishes a dictation the composer's mic stopped, still giving its last words, when slid away, keeping them and logging the press", async () => {
      const { pointer, box, sends, mic, reports, close } = start({}, { composerShown: true, phone: false });

      pointer('pointerdown', 0, 0, 1, 0);
      FakeRecognition.last!.hear(['still', true], ['coming', false]);
      mic().click();
      await flush();
      pointer('pointermove', 100, 100);
      pointer('pointerup', 100, 100, 1, 300);
      await flush();
      expect([box.value, sends, FakeRecognition.last!.aborted]).toEqual(['still coming', [], true]);
      expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 300, movedPx: Math.hypot(100, 100), offPx: Math.hypot(100, 100) } }]);
      close();
    });

    it('leaves its words in the box when slid away after the browser stopped listening', async () => {
      const { pointer, type, box, sends, button, close } = start({}, { composerShown: true, phone: false });

      type('draft');
      pointer('pointerdown');
      FakeRecognition.last!.hear(['scratch that', true]);
      FakeRecognition.last!.end();
      await flush();
      pointer('pointermove', 100, 100);
      pointer('pointerup', 100, 100);
      await flush();
      expect([box.value, sends, button()!.className]).toEqual(['draft scratch that', [], 'hold-talk idle off']);
      expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft scratch that');
      close();
    });

    it('ends when Send is pressed during it, so a refused message is not sent again on release', async () => {
      for (const browserEnded of [false, true]) {
        const { pointer, box, sends, send, error, button, close } = start({}, { composerShown: true, phone: false, send: { fail: [409, 'The session is busy.'] } });

        pointer('pointerdown');
        FakeRecognition.last!.hear(['check the logs', true]);
        if (browserEnded) FakeRecognition.last!.end();
        await flush();
        send().click();
        await flush();
        expect([sends.length, box.value, error(), button()!.className], `browser ended: ${browserEnded}`).toEqual([1, 'check the logs', 'The session is busy.', 'hold-talk idle off']);
        pointer('pointerup');
        await flush();
        expect(sends.length, `browser ended: ${browserEnded}`).toBe(1);
        close();
        // The refused message stays in the work item's draft.
        localStorage.clear();
      }
    });

    it('stays held when the browser stops listening, and its release sends the box', async () => {
      const { pointer, box, sends, close } = start({}, { composerShown: true, phone: false });

      pointer('pointerdown');
      FakeRecognition.last!.hear(['open the logs', true]);
      FakeRecognition.last!.end();
      await flush();
      expect(box.value).toBe('open the logs');
      pointer('pointerup');
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['open the logs']);
      close();
    });
  });

  it('puts words the server refused below the draft, as dictated, with why', async () => {
    const { pointer, sends, box, type, error, close } = start({}, { send: { fail: [409, 'The session ended.'] } });

    type('my draft');
    pointer('pointerdown');
    FakeRecognition.last!.hear(['check it', true]);
    pointer('pointerup');
    FakeRecognition.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['check it']);
    expect(box.value).toBe('my draft\n\ncheck it');
    expect(error()).toBe('The session ended.');
    close();
  });

  it('keeps no long-press menu', () => {
    const { pointer, close } = start();

    expect(pointer('contextmenu')).toBe(false);
    close();
  });
});

/** Ctrl+Space, the default hold-to-talk key. */
const CTRL_SPACE = { code: 'Space', key: ' ', ctrlKey: true };

/** A key event at the focused element, which bubbles to the window; false when a handler prevented its default. */
const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit, at?: number): boolean => {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });

  if (at !== undefined) Object.defineProperty(event, 'timeStamp', { value: at });
  return (document.activeElement ?? document.body).dispatchEvent(event);
};

describe('the hold-to-talk key', () => {
  it('holds on a device with no touch screen and the button off: while the composer is hidden, its words show on a line alone and go alone on release', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { line, button, sends, type, box, close } = start({}, { on: false, touch: false });

    type('a draft');
    expect(key('keydown', CTRL_SPACE)).toBe(false);
    await flush();
    expect(button()).toBeNull();
    expect(line()!.className).toBe('hold-talk-line held alone');
    expect(line()!.textContent).toBe(`${HOLD_LISTENING}${KEY_CANCEL_HINT}`);

    // The held key's repeats neither type nor scroll, and change nothing.
    expect(key('keydown', { ...CTRL_SPACE, repeat: true })).toBe(false);
    expect(FakeRecognition.made.length).toBe(1);
    FakeRecognition.last!.listen();
    FakeRecognition.last!.hear(['check the logs', true]);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect(line()!.textContent).toBe(`check the logs${KEY_CANCEL_HINT}`);

    // Space released before Ctrl ends the hold.
    expect(key('keyup', { code: 'Space', key: ' ', ctrlKey: true })).toBe(false);
    FakeRecognition.last!.end();
    await flush();
    expect([sends.map((one) => one['text']), box.value, line()]).toEqual([['check the logs'], 'a draft', null]);
    close();
  });

  it('drops the words on Esc while held, sending nothing, and leaves a later Esc to the page', async () => {
    const { line, sends, box, type, reports, close } = start({}, { touch: false });

    type('a draft');
    key('keydown', CTRL_SPACE, 0);
    FakeRecognition.last!.hear(['scratch that', true]);
    await flush();
    expect(key('keydown', { code: 'Escape', key: 'Escape', ctrlKey: true }, 900)).toBe(false);
    await flush();
    expect([sends, box.value, line(), FakeRecognition.last!.aborted]).toEqual([[], 'a draft', null, true]);
    expect(reports).toEqual([{ mic: 'hold', cause: 'cancel', press: { ms: 900, movedPx: 0, offPx: 0 } }]);
    key('keyup', { code: 'Space', key: ' ' });
    expect(key('keydown', { code: 'Escape', key: 'Escape' })).toBe(true);
    await flush();
    expect(sends).toEqual([]);
    close();
  });

  it('turns the composer\'s dictation on with a tap while the composer is hidden, which shows it, sending nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { composer, line, sends, close } = start({}, { touch: false, composerShown: false });

    expect(composer.hidden()).toBe(true);
    key('keydown', CTRL_SPACE);
    vi.advanceTimersByTime(HOLD_PRESS_MS - 100);
    key('keyup', CTRL_SPACE);
    await flush();
    expect([composer.dictating(), composer.hidden(), line(), sends]).toEqual([true, false, null, []]);
    close();
  });

  it('ends a hold when the window loses focus, its words below the draft with why, and its later release sends nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { box, sends, error, close } = start({}, { touch: false });

    key('keydown', CTRL_SPACE);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeRecognition.last!.hear(['half a thought', true]);
    window.dispatchEvent(new Event('blur'));
    await flush();
    expect([box.value, error(), FakeRecognition.last!.aborted]).toEqual(['half a thought', holdLost(HOLD_LOST.blur, true), true]);
    key('keyup', CTRL_SPACE);
    await flush();
    expect(sends).toEqual([]);
    close();
  });

  it('says why instead of listening while the session takes no message', async () => {
    const { toastBox, line, close } = start({ session: session({ conversation: 'none' }) }, { touch: false });

    expect(key('keydown', CTRL_SPACE)).toBe(false);
    await flush();
    expect([FakeRecognition.made.length, line(), toastBox.current()?.text]).toEqual([0, null, HOLD_WHY.noMessage]);
    close();
  });

  it('is ignored in another text field, the console, a menu or a dialog, while an input method composes, and for other modifiers', async () => {
    const { line, close } = start({}, { touch: false });
    const other = document.createElement('input');
    const terminal = document.createElement('div');
    const menu = document.createElement('ul');
    const dialog = document.createElement('div');
    const list = document.querySelector<HTMLElement>('#composer-list')!;

    terminal.className = 'xterm';
    terminal.append(document.createElement('textarea'));
    menu.setAttribute('role', 'menu');
    dialog.setAttribute('role', 'dialog');
    dialog.append(document.createElement('button'));
    document.body.append(other, terminal, dialog);

    const tries: Array<[string, () => void, () => void, KeyboardEventInit]> = [
      ['another text field', () => other.focus(), () => other.blur(), CTRL_SPACE],
      ['the console', () => terminal.querySelector('textarea')!.focus(), () => terminal.querySelector('textarea')!.blur(), CTRL_SPACE],
      ['an open menu', () => document.body.append(menu), () => menu.remove(), CTRL_SPACE],
      ['a dialog', () => dialog.querySelector('button')!.focus(), () => dialog.querySelector('button')!.blur(), CTRL_SPACE],
      ["the composer's open list", () => (list.hidden = false), () => (list.hidden = true), CTRL_SPACE],
      ['an input method composing', () => {}, () => {}, { ...CTRL_SPACE, isComposing: true }],
      ['an input method key', () => {}, () => {}, { ...CTRL_SPACE, keyCode: 229 } as KeyboardEventInit],
      ['Ctrl+Shift+Space', () => {}, () => {}, { ...CTRL_SPACE, shiftKey: true }],
      ['Space alone', () => {}, () => {}, { code: 'Space', key: ' ' }],
    ];

    for (const [where, enter, leave, init] of tries) {
      enter();
      expect(key('keydown', init), where).toBe(true);
      key('keyup', init);
      await flush();
      expect([FakeRecognition.made.length, line()], where).toEqual([0, null]);
      leave();
    }

    other.remove();
    terminal.remove();
    dialog.remove();
    close();
  });

  it("holds with the key Settings names in place of Ctrl+Space, and keeps its events from the page's other key handlers", async () => {
    const { line, close } = start({}, { touch: false, key: 'F8' });
    const heard: string[] = [];
    const listen = (event: KeyboardEvent) => void heard.push(`${event.type} ${event.code}`);

    document.addEventListener('keydown', listen);
    document.addEventListener('keyup', listen);
    expect(key('keydown', CTRL_SPACE)).toBe(true);
    expect(FakeRecognition.made.length).toBe(0);
    expect(key('keydown', { code: 'F8', key: 'F8' })).toBe(false);
    expect(key('keydown', { code: 'F8', key: 'F8', repeat: true })).toBe(false);
    await flush();
    expect(line()!.textContent).toBe(`${HOLD_LISTENING}${KEY_CANCEL_HINT}`);
    key('keyup', { code: 'F8', key: 'F8' });
    expect(heard).toEqual(['keydown Space']);
    document.removeEventListener('keydown', listen);
    document.removeEventListener('keyup', listen);
    close();
  });

  it('leaves Esc to the page once another mic ended the hold', async () => {
    const { line, composer, close } = start({}, { touch: false });

    key('keydown', CTRL_SPACE);
    await flush();
    expect(line()).not.toBeNull();
    composer.dictate();
    await flush();
    expect(line()).toBeNull();
    expect(key('keydown', { code: 'Escape', key: 'Escape', ctrlKey: true })).toBe(true);
    key('keyup', CTRL_SPACE);
    close();
  });

  it('says why instead of listening while another work item opens, though the composer still shows', async () => {
    const { cover, toastBox, close } = start({}, { touch: false, composerShown: true, phone: false });

    cover(HOLD_WHY.opening);
    expect(key('keydown', CTRL_SPACE)).toBe(false);
    key('keyup', CTRL_SPACE);
    await flush();
    expect([FakeRecognition.made.length, toastBox.current()?.text]).toEqual([0, HOLD_WHY.opening]);
    close();
  });

  describe('while the composer shows', () => {
    it('holds its mic, with or without the box focused: the words go into the box, the line says Esc cancels, and releasing Ctrl sends the whole box', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { type, box, sends, mic, line, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      box.focus();
      expect(key('keydown', CTRL_SPACE)).toBe(false);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      FakeRecognition.last!.listen();
      FakeRecognition.last!.hear(['fix the login', true]);
      await flush();
      expect([box.value, document.querySelector('.mic-hold-line')!.textContent, mic().className, line()]).toEqual(['draft fix the login', MIC_KEY_SEND, 'mic listening held', null]);
      expect(key('keyup', { code: 'ControlLeft', key: 'Control' })).toBe(false);
      await flush();
      expect([sends.map((one) => one['text']), box.value]).toEqual([['draft fix the login'], '']);

      // The box need not have the focus.
      box.blur();
      type('second');
      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      FakeRecognition.last!.hear(['message', true]);
      key('keyup', CTRL_SPACE);
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['draft fix the login', 'second message']);
      close();
    });

    it('puts the box back as it was before the hold on Esc, sending nothing and stopping dictation', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { type, box, sends, composer, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      FakeRecognition.last!.hear(['never mind', true], ['this', false]);
      await flush();
      expect(box.value).toBe('draft never mind');
      key('keydown', { code: 'Escape', key: 'Escape', ctrlKey: true });
      await flush();
      expect([box.value, composer.get().live, composer.dictating(), sends, document.querySelector('.mic-hold-line')]).toEqual(['draft', '', false, [], null]);
      expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft');
      key('keyup', CTRL_SPACE);
      await flush();
      expect(sends).toEqual([]);
      close();
    });

    it('is a tap released at 299 ms and a hold at 300 ms, timed from the first keydown with no key repeat', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { type, sends, composer, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(299);
      key('keyup', CTRL_SPACE);
      FakeRecognition.last!.listen();
      await flush();
      expect([composer.dictating(), sends]).toEqual([true, []]);
      // A tap turns dictation off again.
      key('keydown', CTRL_SPACE);
      key('keyup', CTRL_SPACE);
      await flush();
      expect(composer.dictating()).toBe(false);

      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(300);
      key('keyup', CTRL_SPACE);
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['draft']);
      close();
    });

    it("keeps the mic's pointer press from taking over the key's, so the box is sent once, on the key's release", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { type, sends, mic, close } = start({}, { touch: false, composerShown: true, phone: false });
      const press = (type: string): void => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });

        Object.defineProperty(event, 'pointerId', { value: 7 });
        mic().dispatchEvent(event);
      };

      type('draft');
      key('keydown', CTRL_SPACE);
      press('pointerdown');
      vi.advanceTimersByTime(300);
      FakeRecognition.last!.hear(['now', true]);
      press('pointerup');
      await flush();
      expect(sends).toEqual([]);
      key('keyup', CTRL_SPACE);
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['draft now']);
      close();
    });

    it('keeps the key from typing when Ctrl is released first, until the key itself is released', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { type, box, sends, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      box.focus();
      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(300);
      expect(key('keyup', { code: 'ControlLeft', key: 'Control' })).toBe(false);
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['draft']);
      expect(key('keydown', { code: 'Space', key: ' ', repeat: true })).toBe(false);
      expect(key('keyup', { code: 'Space', key: ' ' })).toBe(false);
      expect(key('keydown', { code: 'Space', key: ' ' })).toBe(true);
      close();
    });

    it('turns dictation on with a tap, as the mic does, and off with the next', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { composer, sends, close } = start({}, { touch: false, composerShown: true, phone: false });

      key('keydown', CTRL_SPACE);
      key('keyup', CTRL_SPACE);
      FakeRecognition.last!.listen();
      await flush();
      expect(composer.dictating()).toBe(true);
      key('keydown', CTRL_SPACE);
      key('keyup', CTRL_SPACE);
      await flush();
      expect([composer.dictating(), sends]).toEqual([false, []]);
      close();
    });
  });
});
