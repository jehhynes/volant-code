import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'preact';
import { act } from 'preact/test-utils';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { t } from '../../language/pageTexts.js';
import { failureOf } from '../../connection/request.js';
import { mount } from '../../shell/island.js';
import { pageLayout } from '../../shell/pageLayout.js';
import { WORKING_MS } from '../../shell/readDelay.js';
import { Store } from '../../shell/store.js';
import { toast } from '../../shell/toast.js';
import { FAKE_PAUSED, FakeDictation, fakeDictation } from '../../test/fakeDictation.js';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { listRow, scope, sendAnswer, session } from '../../test/pageFixtures.js';
import { composerFeature } from '../composerFeature.js';
import { MicGroup } from '../dictation.js';
import { holdToTalk } from '../holdToTalk.js';
import { HOLD_CANCEL_PX, HOLD_PRESS_MS, holdLost } from '../pressHold.js';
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
  /** Whether the provider can dictate here. */
  recognition?: boolean;
  /** A send's answer: taken unless it names a failure, or held until the test gives it. */
  send?: { fail: [status: number, error: string] } | 'held' | null;
  /** Whether the Agent tab is chosen, whose composer shows; otherwise another tab folds it away. */
  composerShown?: boolean;
  /** Whether the page has the phone's layout; otherwise a wider one. */
  phone?: boolean;
  /** `web.holdToTalkKey`. */
  key?: string;
  /** The selected work item's row, whose Start makes the composer a start draft; none when left out. */
  row?: PageRow;
}

/**
 * The hold-to-talk button over a real composer, which sends its words: the session and the connection in the test's slices, the button drawn
 * again on each change of them, of the setting and of the composer, as the page's tree draws it. Each send is recorded.
 */
function start(patch: Partial<Shown> = {}, { on = true, touch = true, recognition = true, send = null, composerShown = false, phone = true, key = 'Ctrl+Space', row }: Options = {}) {
  FakeDictation.on = recognition;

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
  const turned = { matches: false, changed: [] as Array<() => void> };
  /** A session the page has taken but not drawn yet. */
  let undrawn: SessionView | null | undefined;
  const session_ = { scope: () => shown.get().scope, session: () => (undrawn === undefined ? shown.get().session : undrawn), items: () => [], subscribe: shown.subscribe as never };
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
      voice: { provider: () => fakeDictation, subscribe: () => () => {}, mics: new MicGroup() },
    },
    {
      session: session_,
      connection: { connected: () => shown.get().connected, key: () => pageKey('pk'), state: () => 'live', check: () => {}, subscribe: (listener) => shown.subscribe(() => listener()) },
      // Another work item opening shows its placeholder, which shows the composer.
      selection: { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1, placeholder: () => (covered === null ? null : { workItemId: 2, error: null }), subscribe: () => () => {} },
      layout,
      tabs: { homeShown: () => chat && !maximized, homeChosen: () => chat, showHome: () => {} },
      cards: { chip: () => ({ count: 0, hidden: true, go: () => {} }), subscribe: () => () => {} },
      parts: () => ({ links: { pool: { hides: () => false } } }),
      place: () => null,
      ...(row === undefined ? {} : { starting: { row: () => row, subscribe: () => () => {}, starts: null, environment: () => 'env-a' } }),
    },
  );
  const hold = holdToTalk(
    {
      store,
      touch: { get matches() { return media.matches; }, addEventListener: ((_type: string, listener: () => void) => media.changed.push(listener)) as never },
      portrait: { get matches() { return turned.matches; }, addEventListener: ((_type: string, listener: () => void) => turned.changed.push(listener)) as never },
      signal: closing.signal,
    },
    { settings: { holdToTalk: () => setting.get().on, holdToTalkKey: () => key }, session: session_, composer, layout, connection: { connected: () => shown.get().connected }, conversation: { toEnd: () => void ends++ }, away: () => away },
  );
  const draw = (): void => mount(holdHost, h(hold.Button, { covered }));

  for (const one of [shown, setting, composer, composer.drafts]) one.subscribe(draw);
  document.body.append(composerHost, holdHost);
  draw();

  const box = composerHost.querySelector('textarea')!;
  const button = (): HTMLButtonElement | null => holdHost.querySelector<HTMLButtonElement>('button.hold-talk');
  /**
   * A pointer event on the button at (x, y) at `at` ms; the round button's box is jsdom's empty one at (0, 0) unless the test places it, so a
   * point more than `HOLD_CANCEL_PX` from both it and the press is clearly away.
   */
  const pointer = (type: string, x = 0, y = 0, pointerId = 1, at?: number, primary?: boolean): boolean => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });

    Object.defineProperty(event, 'pointerId', { value: pointerId });
    if (primary !== undefined) Object.defineProperty(event, 'isPrimary', { value: primary });
    // Released with no time given, the press was a hold.
    Object.defineProperty(event, 'timeStamp', { value: at ?? (type === 'pointerdown' ? 0 : HOLD_PRESS_MS) });
    return button()!.dispatchEvent(event);
  };
  /** Places the round button as a circle of `size` px centered at (x, y). */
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
    /** The screen turns to portrait, or back to landscape. */
    portrait: (value: boolean): void => {
      turned.matches = value;
      for (const one of turned.changed) one();
    },
    /** The page takes another session before it draws again. */
    takeUndrawn: (next: SessionView | null): void => {
      undrawn = next;
    },
    /** The Agent tab, whose composer shows, or another tab is chosen. */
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
    /** Settings, Server or a pool ticket takes the work item's place, or leaves it. */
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
    /** Another of the page's mics starts, as a question card's. */
    otherMic: (): void => composer.voice.mics.claim(() => {}),
    error: (): string | null => toastBox.current()?.text ?? null,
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
  FakeDictation.on = false;
  delete (document as { visibilityState?: unknown }).visibilityState;
  FakeDictation.made = [];
});

describe('the hold-to-talk button', () => {
  it('shows with the setting on, on a touch screen with speech recognition, and takes a hold while the work item shown has a session that takes a message', async () => {
    const { button, show, turn, touch, close } = start();

    expect(button()!.getAttribute('aria-label')).toBe(t('conversation.hold.button.tip'));
    expect(button()!.getAttribute('data-tip')).toBe(t('conversation.hold.button.tip'));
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

  it('stays in its corner, dimmed, with why, while it cannot take a hold, and a press says why instead of listening; goes while another work item opens', async () => {
    const { button, pointer, show, cover, mic, error, sends, toastBox, close } = start();

    // Another work item opening shows the composer over the one shown, so the button goes, not dimmed.
    cover(t('conversation.hold.opening.note'));
    expect(button()).toBeNull();
    cover(null);
    expect(button()!.className).toBe('hold-talk idle off');

    const cases: Array<[string, () => void, () => void]> = [
      [t('conversation.hold.pageOffline.note'), () => show({ connected: false }), () => show({ connected: true })],
      [t('conversation.hold.noSession.note'), () => show({ session: null }), () => show({ session: session() })],
      [t('conversation.hold.noMessage.note'), () => show({ session: session({ state: 'ended', conversation: 'none' }) }), () => show({ session: session() })],
      [t('conversation.hold.noMessage.note'), () => show({ session: session({ conversation: 'read-only' }) }), () => show({ session: session() })],
    ];

    for (const [why, block, back] of cases) {
      block();
      await flush();
      expect(button()!.className, why).toBe('hold-talk unavailable off');
      expect(button()!.getAttribute('aria-disabled'), why).toBe('true');
      expect(button()!.getAttribute('data-tip'), why).toBe(why);
      expect(button()!.getAttribute('aria-description'), why).toBe(why);
      expect(button()!.getAttribute('aria-label'), why).toBe(t('conversation.hold.button.tip'));

      const made = FakeDictation.made.length;

      expect(pointer('pointerdown'), why).toBe(false);
      pointer('pointerup');
      await flush();
      expect(FakeDictation.made, why).toHaveLength(made);
      // A reason only says "not now": a default card, not a failure's.
      expect([error(), toastBox.current()?.tone], why).toEqual([why, 'default']);
      back();
      await flush();
      expect(button()!.className, why).toBe('hold-talk idle off');
    }

    // The composer's dictation, its last words not yet in.
    mic().click();
    FakeDictation.last!.hear(['still', false]);
    mic().click();
    await flush();
    expect(button()!.getAttribute('data-tip')).toBe(t('conversation.hold.composerWords.note'));
    FakeDictation.last!.end();
    await flush();
    expect(button()!.className).toBe('hold-talk idle off');
    expect(sends).toEqual([]);
    close();
  });

  it('shows only while a work item is in view: not on the phone\'s list, with no work item shown, or under Settings, Server or a pool ticket, at every layout', async () => {
    const { button, present, show, away, list, phoneLayout, close } = start();
    const views: Array<[string, () => void, () => void]> = [
      ["the phone's list", () => list(true), () => list(false)],
      ['no work item', () => show({ scope: null }), () => show({ scope })],
      ['Settings, Server or a pool ticket', () => away(true), () => away(false)],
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

  it('does not show where dictation cannot run or the device has no touch screen', () => {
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

    const recognition = FakeDictation.last!;

    expect(recognition.started).toBe(true);
    expect(button()!.className).toBe('hold-talk held starting');
    expect(line()!.textContent).toBe(t('conversation.hold.listening.status'));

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

    recognition.hear(['check the logs', true], ['and the tests', true]);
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

  it('shows the cancel look while the finger is off the button, and sends nothing when it is released there', async () => {
    const { pointer, button, line, sends, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['delete everything', true]);
    pointer('pointermove', 200, 0);
    await flush();
    expect(button()!.className).toContain('cancel');
    expect(button()!.querySelector('.codicon-close')).not.toBeNull();
    expect(line()!.className).toBe('hold-talk-line cancel');
    expect(line()!.textContent).toBe(t('conversation.hold.cancel.note'));

    // Back on the button, the words show again.
    pointer('pointermove', 5, 5);
    await flush();
    expect(line()!.textContent).toBe('delete everything');

    pointer('pointermove', 0, 200);
    pointer('pointerup', 0, 200);
    await flush();
    expect(FakeDictation.last!.aborted).toBe(true);
    FakeDictation.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(line()).toBeNull();
    close();
  });

  it('keeps holding while the finger rolls or drifts up to about a button width, and sends on its release there', async () => {
    const { pointer, button, line, sends, close } = start();
    const drift = HOLD_CANCEL_PX - 5;

    pointer('pointerdown');
    FakeDictation.last!.hear(['open the logs', true]);
    pointer('pointermove', drift, 0);
    pointer('pointermove', 0, drift);
    await flush();
    expect([button()!.className, line()!.textContent]).toEqual(['hold-talk held listening', 'open the logs']);
    pointer('pointerup', 0, drift);
    FakeDictation.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the logs']);
    close();
  });

  it("takes a press anywhere in its zone, cancels only once the finger is clearly away from both the press and the button's middle", async () => {
    const { pointer, placeDisc, button, line, sends, close } = start();

    // A 72 px button whose middle is at (500, 500), pressed 50 px right of its middle, off the circle but in the zone.
    placeDisc(500, 500, 72);
    pointer('pointerdown', 550, 500, 1, 1_000);
    FakeDictation.last!.hear(['never mind', true]);
    // Over the button's middle, but 86 px from the press: still held.
    pointer('pointermove', 500, 430);
    await flush();
    expect(line()!.textContent).toBe('never mind');
    // 100 px from the middle, 112 px from the press: clearly away.
    pointer('pointermove', 500, 400);
    await flush();
    expect([button()!.className, line()!.textContent]).toEqual(['hold-talk cancel listening', t('conversation.hold.cancel.note')]);
    pointer('pointerup', 500, 400, 1, 1_940);
    await flush();
    expect(sends).toEqual([]);
    close();
  });

  it('shows that the hold started before the next frame: held, listening, with its line', async () => {
    const { pointer, button, line, close } = start();

    pointer('pointerdown');
    // Only microtasks run: no timer or frame.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect([button()!.className, button()!.getAttribute('aria-pressed'), line()!.textContent]).toEqual(['hold-talk held starting', 'true', t('conversation.hold.listening.status')]);
    close();
  });

  it("keeps the press from the browser's own touch handling and press-and-hold menu, and drops the hold when the browser takes the touch", async () => {
    const { pointer, placeDisc, close } = start();

    placeDisc(0, 0, 72);
    // The press's default (focus, selection, scrolling) is prevented, and so is Windows' press-and-hold right click.
    expect(pointer('pointerdown', 10, 0, 1, 100)).toBe(false);
    expect(pointer('contextmenu', 10, 0)).toBe(false);
    pointer('pointermove', 30, 40);
    pointer('pointercancel', 0, 0, 1, 700);
    await flush();
    close();
  });

  it('sends nothing for a hold that heard nothing, or one the browser took for a gesture, whose words go below the draft with why', async () => {
    const { pointer, sends, box, error, toastBox, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.listen();
    pointer('pointerup');
    FakeDictation.last!.end();
    await flush();
    expect(error()).toBeNull();

    pointer('pointerdown');
    FakeDictation.last!.hear(['scroll', true], ['down', false]);
    pointer('pointercancel');
    FakeDictation.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('scroll down');
    expect(error()).toBe(holdLost(t('conversation.holdLost.touch.error'), true));

    // With no words, it says only why.
    pointer('pointerdown');
    pointer('pointercancel');
    await flush();
    expect([error(), toastBox.current()?.tone]).toEqual(['Dictation stopped: the browser used the touch for something else.', 'danger']);
    close();
  });

  it('keeps the words of a recognition the browser ended while held, and sends them on release', async () => {
    const { pointer, line, sends, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.hear(['open the', false]);
    FakeDictation.last!.end();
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
    FakeDictation.last!.hear(['fix it', true], ['now', false]);
    FakeDictation.last!.fail('network');
    await flush();
    pointer('pointerup');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('fix it now');
    expect(error()).toBe(`Dictation stopped: the speech service was lost. ${t('conversation.hold.below.note')}`);

    // Failed after the release, while its last words were awaited.
    pointer('pointerdown');
    FakeDictation.last!.hear(['and this', true]);
    pointer('pointerup');
    FakeDictation.last!.fail('network');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('fix it now\n\nand this');

    // Failed with no words: only why.
    pointer('pointerdown');
    FakeDictation.last!.fail('no-speech');
    await flush();
    pointer('pointerup');
    await flush();
    expect(error()).toBe('Dictation stopped: no speech was heard.');
    close();
  });

  it('says why dictation stopped listening while held, and still sends the words on release', async () => {
    const { pointer, sends, error, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.hear(['open the', true]);
    FakeDictation.last!.end();
    await flush();
    expect(error()).toBe(FAKE_PAUSED);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['open the']);
    close();
  });

  it('starts no hold until the last one was answered, so the same words twice are two messages', async () => {
    const { pointer, sends, answer, button, error, close } = start({}, { send: 'held' });
    const say = async (): Promise<void> => {
      pointer('pointerdown');
      FakeDictation.last?.hear(['continue', true]);
      pointer('pointerup');
      FakeDictation.last?.end();
      await flush();
    };

    await say();
    expect([button()!.getAttribute('aria-busy'), button()!.className, button()!.dataset['tip']]).toEqual(['true', 'hold-talk unavailable off', t('conversation.hold.sending.note')]);
    const made = FakeDictation.made.length;

    pointer('pointerdown');
    expect([FakeDictation.made.length, error()]).toEqual([made, t('conversation.hold.sending.note')]);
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

  it.each(['button', 'key'])('says Sending… on the line of a hold by the %s once its send lasts 1 second, until the answer', async (by) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const { pointer, answer, line, error, close } = start({}, { send: 'held' });
    const settle = async () => {
      for (let i = 0; i < 5; i++) await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
    };
    const down = () => key('keydown', CTRL_SPACE, 0);

    if (by === 'button') pointer('pointerdown');
    else down();
    FakeDictation.last!.hear(['continue', true]);
    if (by === 'button') pointer('pointerup');
    else key('keyup', CTRL_SPACE, HOLD_PRESS_MS);
    FakeDictation.last!.end();
    await settle();
    act(() => void vi.advanceTimersByTime(WORKING_MS - 1));
    expect(line()).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(line()!.textContent).toBe('Sending…');
    if (by === 'key') {
      down();
      expect(error()).toBe(t('conversation.hold.sending.note'));
    }
    answer();
    await settle();
    expect(line()).toBeNull();
    close();
  });

  it('ends a hold whose button lost the pointer before its release, its words below the draft', async () => {
    const { pointer, sends, button, box, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.hear(['lost', true]);
    pointer('lostpointercapture');
    await flush();
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(button()!.className).toBe('hold-talk idle off');
    pointer('pointerup');
    FakeDictation.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('lost');
    close();
  });

  it('leaves a hold alone when the button is pressed again, and ends it unsent when the browser takes its touch, its words below the draft', async () => {
    const { pointer, sends, box, close } = start();

    pointer('pointerdown', 0, 0, 1);
    FakeDictation.last!.hear(['lost', true]);
    pointer('pointerdown', 0, 0, 2, undefined, true);
    await flush();
    expect([FakeDictation.made.length, FakeDictation.last!.aborted, box.value]).toEqual([1, false, '']);
    pointer('pointercancel', 0, 0, 1);
    await flush();
    expect([sends, box.value, FakeDictation.last!.aborted]).toEqual([[], 'lost', true]);
    close();
  });

  it('leaves a hold-to-talk key hold alone when the button is pressed during it', async () => {
    const { pointer, close } = start();

    key('keydown', CTRL_SPACE);
    await flush();
    expect(FakeDictation.made).toHaveLength(1);
    pointer('pointerdown', 0, 0, 1, undefined, true);
    await flush();
    expect(FakeDictation.made).toHaveLength(1);
    expect(FakeDictation.last!.aborted).toBe(false);
    key('keyup', CTRL_SPACE);
    close();
  });

  it('ignores a second finger while one holds it', async () => {
    const { pointer, sends, close } = start();

    pointer('pointerdown', 0, 0, 1);
    pointer('pointerdown', 0, 0, 2);
    expect(FakeDictation.made).toHaveLength(1);
    FakeDictation.last!.hear(['one', true]);
    pointer('pointerup', 0, 0, 2);
    pointer('pointerup', 0, 0, 1);
    FakeDictation.last!.end();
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
      ['another work item opening', () => cover(t('conversation.hold.opening.note')), () => cover(null)],
      ['Settings, Server or a pool ticket', () => away(true), () => away(false)],
      ["the phone's list", () => list(true), () => list(false)],
    ];

    type('draft');

    for (const [why, change, back] of changes) {
      pointer('pointerdown');
      FakeDictation.last!.hear(['send this', true], ['now', false]);
      change();
      await flush();
      expect(FakeDictation.last!.aborted, why).toBe(true);
      back();
      await flush();
      pointer('pointerup');
      FakeDictation.last!.end();
      await flush();
      expect(sends, why).toEqual([]);
      expect(button()!.className, why).toBe('hold-talk idle off');
      // The words heard so far, those still changing too, go below the hold's own work item's draft, as dictated, with why.
      expect(box.value, why).toBe('draft\n\nsend this now');
      expect(error(), why).toBe(why === 'offline' ? holdLost(t('conversation.holdLost.offline.error'), true) : t('conversation.hold.kept.error'));
      type('draft');
    }

    // Released, it waits for the last words; the work item changing meanwhile sends nothing, and they go below its draft too.
    pointer('pointerdown');
    FakeDictation.last!.hear(['send this', true]);
    pointer('pointerup');
    show({ scope: { ...scope, workItemId: 2 } });
    await flush();
    FakeDictation.last!.end();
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
    FakeDictation.last!.hear(['spoken', true]);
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

  it('sends nothing for a hold released while a typed message is on its way, though its last words come after the answer', async () => {
    const { pointer, type, box, sends, answer, error, close } = start({}, { send: 'held' });

    type('typed message');
    document.querySelector<HTMLButtonElement>('button.send')!.click();
    await flush();
    pointer('pointerdown');
    FakeDictation.last!.hear(['spoken', true]);
    pointer('pointerup');
    answer();
    await flush();
    FakeDictation.last!.end();
    await flush();
    expect([sends.map((one) => one['text']), box.value, error()]).toEqual([['typed message'], 'spoken', t('conversation.hold.waits.error')]);
    close();
  });

  it("keeps a lost hold's words in its work item's own draft, not in New session in this work item…'s", async () => {
    const { pointer, type, box, composer, sends, close } = start();

    type('draft');
    pointer('pointerdown');
    FakeDictation.last!.hear(['spoken', true]);
    composer.newSession();
    await flush();
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(sends).toEqual([]);
    expect(box.value).toBe('');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft\n\nspoken');
    close();
  });

  it('ends a hold when the page is hidden, its words below the draft, with why', async () => {
    const { pointer, sends, box, error, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.hear(['send this', true]);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(FakeDictation.last!.aborted).toBe(true);
    delete (document as { visibilityState?: unknown }).visibilityState;
    pointer('pointerup');
    FakeDictation.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('send this');
    expect(error()).toBe(holdLost(t('conversation.holdLost.hidden.error'), true));
    close();
  });

  it('ends a hold still finishing after its release when the page is left, sending nothing', async () => {
    const { pointer, sends, box, error, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.hear(['send this', true]);
    pointer('pointerup');
    expect(FakeDictation.last!.stopped).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    FakeDictation.last!.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('send this');
    expect(error()).toBe(holdLost(t('conversation.holdLost.hidden.error'), true));
    close();
  });

  it("ends a hold when another of the page's mics starts, as a question card's, its words below the draft", async () => {
    const { pointer, button, otherMic, sends, box, close } = start();

    pointer('pointerdown');
    const held = FakeDictation.last!;

    held.hear(['from the button', true]);
    otherMic();
    await flush();
    expect(held.aborted).toBe(true);
    expect(button()!.className).toBe('hold-talk idle off');
    held.end();
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('from the button');

    // Released and finishing, the mic starting drops it at once, before the page draws again.
    pointer('pointerdown');
    const finishing = FakeDictation.last!;

    finishing.hear(['too late', true]);
    pointer('pointerup');
    otherMic();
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

    composer.voice.mics.join(finishCard, () => false);
    pointer('pointerdown');
    expect(card).toHaveBeenCalledTimes(1);

    const held = FakeDictation.last!;

    held.hear(['for the card', false]);
    // The card's mic starts.
    composer.voice.mics.claim(finishCard);
    await flush();
    expect(held.aborted).toBe(true);
    pointer('pointerup');
    await flush();
    expect(sends).toEqual([]);
    expect(box.value).toBe('for the card');
    expect(error()).toBe(holdLost(t('conversation.holdLost.otherMic.error'), true));
    close();
  });

  it("does not show while the composer shows on a phone, shows to hold the composer's mic outside it, and shows for its own hold on another tab or under the maximized column", async () => {
    for (const phone of [true, false]) {
      const { button, present, hold, chatTab, maximize, composer, close } = start({}, { composerShown: true, phone });
      const withComposer = phone ? [null, false, false] : [t('conversation.hold.box.tip'), true, true];

      expect([button()?.getAttribute('aria-label') ?? null, present(), hold.boxed()], `phone ${phone}`).toEqual(withComposer);
      chatTab(false);
      expect([button()?.className, button()?.getAttribute('aria-label'), present(), hold.boxed(), composer.hidden()], `phone ${phone}`).toEqual(['hold-talk idle off', t('conversation.hold.button.tip'), true, false, true]);
      chatTab(true);
      expect([button()?.getAttribute('aria-label') ?? null, present(), hold.boxed()], `phone ${phone}`).toEqual(withComposer);
      // Maximized, the History and Artifacts column covers the composer.
      maximize(true);
      expect([button()?.className, button()?.getAttribute('aria-label'), composer.hidden()], `phone ${phone}`).toEqual(['hold-talk idle off', t('conversation.hold.button.tip'), true]);
      maximize(false);
      expect(button()?.getAttribute('aria-label') ?? null, `phone ${phone}`).toBe(withComposer[0]);
      close();
    }
  });

  it("looks unavailable, and says why at a press, while the composer's draft is on its way", async () => {
    const row = listRow(1, { actions: [{ id: 'start', label: 'Start', icon: 'play', group: 'main', form: null }], main: 'start' });
    const { composer, button, box, pointer, error, type, close } = start({ session: null }, { composerShown: true, phone: false, row });

    // In place of the start draft's own spec, whose Start reads the server first.
    composer.drafts.register(
      { kind: 'start', label: 'First message', placeholder: () => '', button: () => null, note: () => null, chips: () => null, cancel: () => null, dictates: true, ready: () => true, send: () => new Promise(() => {}), dropsOnLeave: false, opened: () => {}, fields: () => ({}), closed: () => {} },
      () => () => {},
    );
    type('the first message');
    expect(button()!.className).toBe('hold-talk idle off');
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect([button()!.className, button()!.getAttribute('aria-disabled'), button()!.dataset['tip']]).toEqual(['hold-talk unavailable off', 'true', t('conversation.hold.frozen.note')]);
    pointer('pointerdown');
    expect([FakeDictation.made, error()]).toEqual([[], t('conversation.hold.frozen.note')]);
    close();
  });

  it("shows to hold the composer's mic only on a touch screen with the setting on, and not while no session takes a message", async () => {
    const { button, turn, touch, show, close } = start({}, { composerShown: true, phone: false });

    expect(button()!.getAttribute('aria-label')).toBe(t('conversation.hold.box.tip'));
    turn(false);
    await flush();
    expect(button()).toBeNull();
    turn(true);
    touch(false);
    await flush();
    expect(button()).toBeNull();
    touch(true);
    await flush();
    expect(button()!.getAttribute('aria-label')).toBe(t('conversation.hold.box.tip'));
    // The composer shows no mic for a session that takes no message.
    show({ session: session({ conversation: 'read-only' }) });
    await flush();
    expect(button()).toBeNull();
    close();
  });

  it("does not hold the composer's mic in portrait, whose composer's mic is within reach, and still shows for its own hold on another tab", async () => {
    const { button, present, hold, portrait, chatTab, close } = start({}, { composerShown: true, phone: false });

    portrait(true);
    await flush();
    expect([button(), present(), hold.boxed()]).toEqual([null, false, false]);
    chatTab(false);
    expect([button()?.getAttribute('aria-label'), present()]).toEqual([t('conversation.hold.button.tip'), true]);
    chatTab(true);
    portrait(false);
    await flush();
    expect([button()?.getAttribute('aria-label'), present(), hold.boxed()]).toEqual([t('conversation.hold.box.tip'), true, true]);
    close();
  });

  it("holds the composer's mic while the composer shows outside the phone's layout: the words go into the box, its mic shows it listens, and the release sends the whole box", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { pointer, type, box, sends, mic, line, button, close } = start({}, { composerShown: true, phone: false });

    type('draft');
    expect(pointer('pointerdown')).toBe(false);
    // Held from the press's first frame, though the press is still a tap.
    await flush();
    expect(button()!.className).toBe('hold-talk held starting');
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['fix the login', true]);
    await flush();
    expect([box.value, mic().className, button()!.className, button()!.getAttribute('aria-pressed'), line()]).toEqual(['draft fix the login', 'mic listening held', 'hold-talk held listening', 'true', null]);
    pointer('pointerup');
    await flush();
    expect([sends.map((one) => one['text']), box.value, button()!.className]).toEqual([['draft fix the login'], '', 'hold-talk idle off']);
    expect(FakeDictation.made).toHaveLength(1);
    close();
  });

  it("ignores a second finger on the composer's mic while the button holds it, so only the first finger's release sends the box", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { pointer, type, sends, mic, button, close } = start({}, { composerShown: true, phone: false });
    const second = (type: string): void => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });

      Object.defineProperties(event, { pointerId: { value: 2 }, isPrimary: { value: false } });
      mic().dispatchEvent(event);
    };

    type('draft');
    pointer('pointerdown');
    vi.advanceTimersByTime(200);
    second('pointerdown');
    vi.advanceTimersByTime(100);
    second('pointerup');
    FakeDictation.last!.hear(['more', true]);
    await flush();
    expect([sends, button()!.className]).toEqual([[], 'hold-talk held listening']);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['draft more']);
    close();
  });

  it('does not come back looking held when it went away under a press', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { pointer, show, button, composer, close } = start({}, { composerShown: true, phone: false });

    pointer('pointerdown');
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect(button()!.getAttribute('aria-pressed')).toBe('true');
    // The composer's mic goes, and the button with it, before the release.
    show({ session: session({ conversation: 'read-only' }) });
    FakeDictation.last!.end();
    await flush();
    expect(button()).toBeNull();
    show({ session: session() });
    await flush();
    expect([button()!.className, button()!.getAttribute('aria-pressed'), composer.dictating()]).toEqual(['hold-talk idle off', 'false', false]);
    close();
  });

  it("ends a hold of the composer's mic unsent, its words in the box, when the screen turns to portrait under it", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { pointer, portrait, type, box, sends, mic, button, composer, close } = start({}, { composerShown: true, phone: false });

    type('draft');
    pointer('pointerdown');
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['fix it', true]);
    await flush();
    expect(mic().className).toBe('mic listening held');
    portrait(true);
    await flush();
    FakeDictation.last!.end();
    await flush();
    expect([button(), sends, box.value, mic().className, composer.dictating()]).toEqual([null, [], 'draft fix it', 'mic off', false]);
    close();
  });

  it("keeps the box unsent when a hold of the composer's mic is released clearly away, showing the cancel look", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { pointer, placeDisc, type, box, sends, mic, button, close } = start({}, { composerShown: true, phone: false });

    type('draft');
    placeDisc(0, 0, 72);
    pointer('pointerdown');
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['not this', true]);
    pointer('pointermove', 0, -(HOLD_CANCEL_PX + 40));
    await flush();
    expect([button()!.className, mic().className]).toEqual(['hold-talk cancel listening', 'mic listening cancel']);
    pointer('pointerup', 0, -(HOLD_CANCEL_PX + 40));
    FakeDictation.last!.end();
    await flush();
    expect([sends, box.value, button()!.className]).toEqual([[], 'draft not this', 'hold-talk idle off']);
    close();
  });

  it('ends a hold when the composer comes to show, as on switching to the Agent tab or restoring the maximized column, its words below the draft', async () => {
    for (const phone of [true, false]) {
      for (const [how, hide, reveal] of [
        ['the Agent tab', (one: ReturnType<typeof start>) => one.chatTab(false), (one: ReturnType<typeof start>) => one.chatTab(true)],
        ['the maximized column restored', (one: ReturnType<typeof start>) => one.maximize(true), (one: ReturnType<typeof start>) => one.maximize(false)],
      ] as const) {
        const one = start({}, { composerShown: true, phone });
        const why = `${how}, phone ${phone}`;

        hide(one);
        one.type('draft');
        one.pointer('pointerdown');
        FakeDictation.last!.hear(['open the', true], ['logs', false]);
        reveal(one);
        await flush();
        // Outside the phone's layout, the button then holds the composer's mic.
        expect([one.button()?.getAttribute('aria-label') ?? null, FakeDictation.last!.aborted, one.box.value, one.error(), one.sends], why).toEqual([phone ? null : t('conversation.hold.box.tip'), true, 'draft\n\nopen the logs', t('conversation.hold.kept.error'), []]);
        expect(one.composer.dictating(), why).toBe(false);
        one.close();
        localStorage.clear();
      }
    }
  });

  it('sends its words alone from its own line while the maximized column covers the composer, and never shows the composer', async () => {
    const { pointer, type, box, line, sends, composer, button, maximize, close } = start({}, { composerShown: true, phone: false });

    type('draft');
    maximize(true);
    expect([composer.hidden(), button()!.getAttribute('aria-label')]).toEqual([true, t('conversation.hold.button.tip')]);
    pointer('pointerdown');
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['open the logs', true]);
    await flush();
    expect([composer.dictating(), composer.hidden(), line()!.textContent, box.value]).toEqual([false, true, 'open the logs', 'draft']);
    pointer('pointerup');
    FakeDictation.last!.end();
    await flush();
    expect([sends.map((one) => one['text']), box.value, composer.hidden()]).toEqual([['open the logs'], 'draft', true]);
    close();
  });

  it("puts its words in a not-started work item's start draft under the maximized column, starting nothing", async () => {
    const row = listRow(1, { actions: [{ id: 'start', label: 'Start', icon: 'play', group: 'main', form: null }], main: 'start' });
    const { pointer, type, box, sends, composer, button, maximize, error, close } = start({ session: null }, { composerShown: true, phone: false, row });

    expect(composer.get().workItemId).toBe('1');
    type('Mind the cache.');
    maximize(true);
    expect([composer.hidden(), button()!.getAttribute('aria-disabled')]).toEqual([true, null]);
    pointer('pointerdown');
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['open the logs', true]);
    await flush();
    pointer('pointerup');
    FakeDictation.last!.end();
    await flush();
    expect([sends, box.value]).toEqual([[], 'Mind the cache. open the logs']);

    // A dictation that failed puts its words there too, with why.
    pointer('pointerdown');
    FakeDictation.last!.hear(['and the tests', true]);
    pointer('pointerup');
    FakeDictation.last!.fail('network');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'Mind the cache. open the logs and the tests', expect.stringContaining('the speech service was lost')]);
    close();
  });

  it('puts words the server refused below the draft, as dictated, with why', async () => {
    const { pointer, sends, box, type, error, close } = start({}, { send: { fail: [409, 'The session ended.'] } });

    type('my draft');
    pointer('pointerdown');
    FakeDictation.last!.hear(['check it', true]);
    pointer('pointerup');
    FakeDictation.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['check it']);
    expect(box.value).toBe('my draft\n\ncheck it');
    expect(error()).toBe('The session ended.');
    close();
  });

  it('sends nothing for a tap, whose words, those still changing too, go below the draft', async () => {
    const { pointer, type, box, sends, error, button, close } = start();

    type('a draft');
    pointer('pointerdown', 0, 0, 1, 1_000);
    FakeDictation.last!.hear(['check', true], ['the logs', false]);
    pointer('pointerup', 0, 0, 1, 1_000 + HOLD_PRESS_MS - 1);
    await flush();
    expect([sends, box.value, error(), FakeDictation.last!.aborted, button()!.className]).toEqual([[], 'a draft\n\ncheck the logs', t('conversation.hold.below.note'), true, 'hold-talk idle off']);
    // With no words, it says nothing.
    type('');
    pointer('pointerdown', 0, 0, 1, 2_000);
    pointer('pointerup', 0, 0, 1, 2_100);
    await flush();
    expect([sends, box.value]).toEqual([[], '']);
    close();
  });

  it("tells a tap from a hold of the composer's mic by its events' times, though the page's timer ran late or not at all", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { composer, pointer, type, sends, button, close } = start({}, { composerShown: true, phone: false });

    type('draft');
    pointer('pointerdown', 0, 0, 1, 1_000);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    pointer('pointerup', 0, 0, 1, 1_000 + HOLD_PRESS_MS - 1);
    await flush();
    expect([sends, composer.dictating(), button()!.getAttribute('aria-pressed')]).toEqual([[], true, 'false']);
    pointer('pointerdown', 0, 0, 1, 2_000);
    pointer('pointerup', 0, 0, 1, 2_000 + HOLD_PRESS_MS);
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['draft']);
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

  Object.defineProperty(event, 'timeStamp', { value: at ?? performance.now() });
  return (document.activeElement ?? document.body).dispatchEvent(event);
};

describe('the hold-to-talk key', () => {
  it('holds on a device with no touch screen and the button off: while the composer is hidden, its words show on a line alone and go alone on release', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { line, button, sends, type, box, close } = start({}, { on: false, touch: false });

    type('a draft');
    expect(key('keydown', CTRL_SPACE)).toBe(false);
    await flush();
    expect(button()).toBeNull();
    expect(line()!.className).toBe('hold-talk-line held alone');
    expect(line()!.textContent).toBe(`${t('conversation.hold.listening.status')}${t('conversation.hold.keyCancel.note')}`);

    // The held key's repeats neither type nor scroll, and change nothing.
    expect(key('keydown', { ...CTRL_SPACE, repeat: true })).toBe(false);
    expect(FakeDictation.made.length).toBe(1);
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['check the logs', true]);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect(line()!.textContent).toBe(`check the logs${t('conversation.hold.keyCancel.note')}`);

    // Space released before Ctrl ends the hold.
    expect(key('keyup', { code: 'Space', key: ' ', ctrlKey: true })).toBe(false);
    FakeDictation.last!.end();
    await flush();
    expect([sends.map((one) => one['text']), box.value, line()]).toEqual([['check the logs'], 'a draft', null]);
    close();
  });

  it('drops the words on Esc while held, sending nothing, and leaves a later Esc to the page', async () => {
    const { line, sends, box, type, close } = start({}, { touch: false });

    type('a draft');
    key('keydown', CTRL_SPACE, 0);
    FakeDictation.last!.hear(['scratch that', true]);
    await flush();
    expect(key('keydown', { code: 'Escape', key: 'Escape', ctrlKey: true }, 900)).toBe(false);
    await flush();
    expect([sends, box.value, line(), FakeDictation.last!.aborted]).toEqual([[], 'a draft', null, true]);
    key('keyup', { code: 'Space', key: ' ' });
    expect(key('keydown', { code: 'Escape', key: 'Escape' })).toBe(true);
    await flush();
    expect(sends).toEqual([]);
    close();
  });

  it('does nothing with a tap while the composer is hidden, which stays hidden with its dictation off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { composer, line, sends, close } = start({}, { touch: false, composerShown: false });

    expect(composer.hidden()).toBe(true);
    key('keydown', CTRL_SPACE);
    vi.advanceTimersByTime(HOLD_PRESS_MS - 100);
    key('keyup', CTRL_SPACE);
    await flush();
    expect([composer.dictating(), composer.hidden(), line(), sends]).toEqual([false, true, null, []]);
    close();
  });

  it("tells a tap from a hold by its events' times, a tap's words going below the draft", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const held = start({}, { touch: false });

    key('keydown', CTRL_SPACE, 1_000);
    FakeDictation.last!.hear(['open the logs', true]);
    key('keyup', CTRL_SPACE, 1_000 + HOLD_PRESS_MS);
    FakeDictation.last!.end();
    await flush();
    expect([held.sends.map((one) => one['text']), held.composer.dictating()]).toEqual([['open the logs'], false]);
    held.close();

    const { composer, type, box, sends, error, close } = start({}, { touch: false });

    type('a draft');
    key('keydown', CTRL_SPACE, 2_000);
    FakeDictation.last!.hear(['check', true], ['the logs', false]);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    key('keyup', CTRL_SPACE, 2_000 + HOLD_PRESS_MS - 1);
    await flush();
    expect([sends, box.value, error(), composer.dictating(), composer.hidden()]).toEqual([[], 'a draft\n\ncheck the logs', t('conversation.hold.below.note'), false, true]);
    close();
  });

  it("changes nothing when a finger whose own hold ended moves, lifts or is lost during the key's hold", async () => {
    const { pointer, line, sends, show, close } = start();

    for (const [end, x] of [['pointermove', HOLD_CANCEL_PX * 3], ['pointerup', 0], ['pointercancel', 0]] as const) {
      pointer('pointerdown');
      show({ connected: false });
      await flush();
      show({ connected: true });
      await flush();
      key('keydown', CTRL_SPACE, 0);
      await flush();
      pointer(end, x, x);
      await flush();
      expect(line()?.className, end).toBe('hold-talk-line held');
      key('keydown', { code: 'Escape', key: 'Escape', ctrlKey: true });
      key('keyup', CTRL_SPACE);
      await flush();
    }

    expect(sends).toEqual([]);
    close();
  });

  it('ends a hold when the window loses focus, its words below the draft with why, and its later release sends nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { box, sends, error, close } = start({}, { touch: false });

    key('keydown', CTRL_SPACE);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeDictation.last!.hear(['half a thought', true]);
    window.dispatchEvent(new Event('blur'));
    await flush();
    expect([box.value, error(), FakeDictation.last!.aborted]).toEqual(['half a thought', holdLost(t('conversation.holdLost.blur.error'), true), true]);
    key('keyup', CTRL_SPACE);
    await flush();
    expect(sends).toEqual([]);
    close();
  });

  it('says why instead of listening while the session takes no message', async () => {
    const { toastBox, line, close } = start({ session: session({ conversation: 'none' }) }, { touch: false });

    expect(key('keydown', CTRL_SPACE)).toBe(false);
    await flush();
    expect([FakeDictation.made.length, line(), toastBox.current()?.text]).toEqual([0, null, t('conversation.hold.noMessage.note')]);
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
      expect([FakeDictation.made.length, line()], where).toEqual([0, null]);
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
    expect(FakeDictation.made.length).toBe(0);
    expect(key('keydown', { code: 'F8', key: 'F8' })).toBe(false);
    expect(key('keydown', { code: 'F8', key: 'F8', repeat: true })).toBe(false);
    await flush();
    expect(line()!.textContent).toBe(`${t('conversation.hold.listening.status')}${t('conversation.hold.keyCancel.note')}`);
    key('keyup', { code: 'F8', key: 'F8' });
    expect(heard).toEqual(['keydown Space']);
    document.removeEventListener('keydown', listen);
    document.removeEventListener('keyup', listen);
    close();
  });

  it('leaves Esc to the page once another mic ended the hold', async () => {
    const { line, otherMic, close } = start({}, { touch: false });

    key('keydown', CTRL_SPACE);
    await flush();
    expect(line()).not.toBeNull();
    otherMic();
    await flush();
    expect(line()).toBeNull();
    expect(key('keydown', { code: 'Escape', key: 'Escape', ctrlKey: true })).toBe(true);
    key('keyup', CTRL_SPACE);
    close();
  });

  it('says why instead of listening while another work item opens, though the composer still shows', async () => {
    const { cover, toastBox, close } = start({}, { touch: false, composerShown: true, phone: false });

    cover(t('conversation.hold.opening.note'));
    expect(key('keydown', CTRL_SPACE)).toBe(false);
    key('keyup', CTRL_SPACE);
    await flush();
    expect([FakeDictation.made.length, toastBox.current()?.text, toastBox.current()?.tone]).toEqual([0, t('conversation.hold.opening.note'), 'default']);
    close();
  });

  describe('while the composer shows', () => {
    it('holds its mic, with or without the box focused: the words go into the box, the line says Esc cancels, and releasing Ctrl sends the whole box', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const { type, box, sends, mic, line, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      box.focus();
      expect(key('keydown', CTRL_SPACE)).toBe(false);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      FakeDictation.last!.listen();
      FakeDictation.last!.hear(['fix the login', true]);
      await flush();
      expect([box.value, document.querySelector('.mic-hold-line')!.textContent, mic().className, line()]).toEqual(['draft fix the login', t('conversation.mic.keySend.note'), 'mic listening held', null]);
      expect(key('keyup', { code: 'ControlLeft', key: 'Control' })).toBe(false);
      await flush();
      expect([sends.map((one) => one['text']), box.value]).toEqual([['draft fix the login'], '']);

      // The box need not have the focus.
      box.blur();
      type('second');
      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      FakeDictation.last!.hear(['message', true]);
      key('keyup', CTRL_SPACE);
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['draft fix the login', 'second message']);
      close();
    });

    it('puts the box back as it was before the hold on Esc, sending nothing and stopping dictation', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const { type, box, sends, composer, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      FakeDictation.last!.hear(['never mind', true], ['this', false]);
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
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const { type, sends, composer, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      key('keydown', CTRL_SPACE);
      vi.advanceTimersByTime(299);
      key('keyup', CTRL_SPACE);
      FakeDictation.last!.listen();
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

    it("goes by its events' times, though the page's timer ran late or not at all", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const { type, sends, composer, close } = start({}, { touch: false, composerShown: true, phone: false });

      type('draft');
      key('keydown', CTRL_SPACE, 1_000);
      vi.advanceTimersByTime(HOLD_PRESS_MS);
      key('keyup', CTRL_SPACE, 1_000 + HOLD_PRESS_MS - 1);
      await flush();
      expect([composer.dictating(), sends]).toEqual([true, []]);
      key('keydown', CTRL_SPACE, 2_000);
      key('keyup', CTRL_SPACE, 2_000 + HOLD_PRESS_MS);
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['draft']);
      close();
    });

    it("keeps the mic's pointer press from taking over the key's, so the box is sent once, on the key's release", async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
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
      FakeDictation.last!.hear(['now', true]);
      press('pointerup');
      await flush();
      expect(sends).toEqual([]);
      key('keyup', CTRL_SPACE);
      await flush();
      expect(sends.map((one) => one['text'])).toEqual(['draft now']);
      close();
    });

    it('keeps the key from typing when Ctrl is released first, until the key itself is released', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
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
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      const { composer, sends, close } = start({}, { touch: false, composerShown: true, phone: false });

      key('keydown', CTRL_SPACE);
      key('keyup', CTRL_SPACE);
      FakeDictation.last!.listen();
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
