import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { t } from '../../language/pageTexts.js';
import { failureOf } from '../../connection/request.js';
import { Store } from '../../shell/store.js';
import { toast } from '../../shell/toast.js';
import { FakeDictation, fakeDictation } from '../../test/fakeDictation.js';
import { scope, sendAnswer, session } from '../../test/pageFixtures.js';
import { composerFeature } from '../composerFeature.js';
import { MicGroup } from '../dictation.js';
import { draftOf, isDictated } from '../drafts.js';
import { HOLD_PRESS_MS, holdLost } from '../pressHold.js';
import { pageKey } from '../../test/pageKeys.js';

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
 * the conversation's place while `cover` names its owner. With `held`, a send waits for `answer`.
 */
function start(held = false) {
  FakeDictation.on = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

  const host = document.createElement('div');
  const toastHost = document.createElement('div');
  const closing = new AbortController();
  const store = new Store();
  const shown = store.own<'shown', Shown>('shown', { connected: true, session: session() });
  const covered = store.own<'covered', string | null>('covered', null);
  const toastBox = toast(toastHost);
  const sends: Array<Record<string, unknown>> = [];
  const waiting: Array<(answer: unknown) => void> = [];
  let ops = 0;
  const route = (declared: { path: string }, body: Record<string, unknown>) => {
    const name = declared.path.slice(declared.path.lastIndexOf('/') + 1);

    if (name !== 'send') {
      return Promise.resolve({ failed: { status: 404, body: { error: `No answer for ${name}.` }, failure: failureOf(404) } });
    }

    sends.push(body);
    if (held) return new Promise((resolve) => waiting.push(resolve));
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
      voice: { provider: () => fakeDictation, subscribe: () => () => {}, mics: new MicGroup() },
    },
    {
      session: { scope: () => scope, session: () => shown.get().session, items: () => [], subscribe: shown.subscribe as never },
      connection: { connected: () => shown.get().connected, key: () => pageKey('pk'), state: () => 'live', check: () => {}, subscribe: (listener) => shown.subscribe(() => listener()) },
      selection: { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1, placeholder: () => null, subscribe: () => () => {} },
      layout: { listing: () => false, maximized: () => false, maximize: () => {}, subscribe: () => () => {} },
      tabs: { homeShown: () => true, homeChosen: () => true, showHome: () => {} },
      cards: { chip: () => ({ count: 0, hidden: true, go: () => {} }), subscribe: () => () => {} },
      parts: () => ({ links: { pool: { hides: () => false } } }),
      place: () => null,
      cover: { owner: () => covered.get(), kind: () => (covered.get() === null ? null : 'new-work-item'), pool: () => null, showAgent: () => {}, subscribe: (listener) => covered.subscribe(() => listener()) },
    },
  );

  document.body.append(host);

  const box = host.querySelector('textarea')!;
  const mic = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('button.mic')!;
  /** A pointer event on the mic at (x, y) at `at` ms, else the test's time; the mic's box is jsdom's empty one at (0, 0), so a point far from it and the press is clearly away. */
  const pointer = (type: string, x = 0, y = 0, at?: number, primary?: boolean): boolean => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });

    Object.defineProperty(event, 'pointerId', { value: 1 });
    if (primary !== undefined) Object.defineProperty(event, 'isPrimary', { value: primary });
    Object.defineProperty(event, 'timeStamp', { value: at ?? performance.now() });
    return mic().dispatchEvent(event);
  };

  return {
    composer,
    box,
    mic,
    pointer,
    sends,
    /** Answers the oldest send held: taken, or refused with why. */
    answer: async (error?: string): Promise<void> => {
      waiting.shift()!(error === undefined ? { value: sendAnswer(`m${sends.length}`) } : { failed: { status: 409, body: { error }, failure: failureOf(409) } });
      await flush();
    },
    clickSend: (): void => host.querySelector<HTMLButtonElement>('button.send')!.click(),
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
  FakeDictation.trails = false;
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  FakeDictation.on = false;
  FakeDictation.made = [];
});

describe("the composer's mic, tapped or held", () => {
  it('names both: tap to turn dictation on or off, hold to talk and send', () => {
    const { mic, close } = start();

    expect(mic().getAttribute('aria-label')).toMatch(/^Mic off\. Tap to start dictation.* Hold to talk, and release to send the whole message, .* Slide away to keep the words without sending\.$/);
    expect(mic().dataset['tip']).toMatch(/Tap .*Hold to talk/);
    close();
  });

  it('turns dictation on with a tap and off with the next, the click that follows each release changing nothing, and the keyboard still toggles', async () => {
    const { mic, pointer, click, sends, line, close } = start();

    pointer('pointerdown');
    expect(FakeDictation.last!.started).toBe(true);
    pointer('pointerup');
    click(1);
    FakeDictation.last!.listen();
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect([mic().className, mic().getAttribute('aria-pressed'), line(), FakeDictation.last!.stopped, FakeDictation.made.length]).toEqual(['mic listening', 'true', null, false, 1]);

    pointer('pointerdown');
    pointer('pointerup');
    click(1);
    await flush();
    expect([FakeDictation.last!.stopped, FakeDictation.made.length, sends]).toEqual([true, 1, []]);
    FakeDictation.last!.end();
    await flush();

    // Enter or Space on the focused mic.
    click(0);
    expect(FakeDictation.made.length).toBe(2);
    close();
  });

  it('dictates into the box while held, says a release sends, and on release sends the whole box once, the words still being heard as they are', async () => {
    const { mic, hold, pointer, type, box, sends, line, close } = start();

    type('draft');
    hold();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['fix the', true], ['login', false]);
    await flush();
    expect([mic().className, line(), box.value]).toEqual(['mic listening held', null, 'draft fix the']);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => [one['text'], one['dictated']])).toEqual([['draft fix the login', true]]);
    expect([box.value, FakeDictation.last!.aborted, mic().className, line()]).toEqual(['', true, 'mic off', null]);
    close();
  });

  it('is a tap or a hold by the time its events name, though a busy page runs its timer late or not at all', async () => {
    const { composer, pointer, type, box, sends, mic, line, close } = start();

    type('draft');
    pointer('pointerdown', 0, 0, 1_000);
    // The page was busy: the timer runs before the release of a press that lasted 299 ms.
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeDictation.last!.listen();
    pointer('pointerup', 0, 0, 1_000 + HOLD_PRESS_MS - 1);
    await flush();
    expect([sends, box.value, composer.dictating(), mic().className, line()]).toEqual([[], 'draft', true, 'mic listening', null]);
    // The next tap turns dictation off, as after any tap.
    pointer('pointerdown', 0, 0, 2_000);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    pointer('pointerup', 0, 0, 2_100);
    FakeDictation.last!.end();
    await flush();
    expect([sends, composer.dictating()]).toEqual([[], false]);

    // The release of a press that lasted 300 ms comes before the timer ran.
    pointer('pointerdown', 0, 0, 3_000);
    pointer('pointerup', 0, 0, 3_000 + HOLD_PRESS_MS);
    await flush();
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect([sends.map((one) => one['text']), mic().className]).toEqual([['draft'], 'mic off']);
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
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['hello wor', false]);
    await tap();
    FakeDictation.last!.hear(['hello world', true]);
    FakeDictation.last!.end();
    await flush();
    expect([box.value, composer.get().live]).toEqual(['hello world', '']);
    close();
  });

  it('leaves a hold alone when the mic is pressed again, and ends it unsent when the browser takes its touch, keeping its words', async () => {
    const { mic, hold, pointer, box, sends, close } = start();

    hold();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['fix the', true], ['login', false]);
    await flush();
    for (const primary of [false, true]) pointer('pointerdown', 0, 0, undefined, primary);
    await flush();
    expect([FakeDictation.made.length, FakeDictation.last!.aborted, mic().className]).toEqual([1, false, 'mic listening held']);
    pointer('pointercancel');
    await flush();
    expect([sends, box.value, FakeDictation.last!.aborted, mic().className]).toEqual([[], 'fix the login', true, 'mic off']);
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
    FakeDictation.last!.listen();
    await flush();
    pointer('pointerup');
    await flush();
    expect([sent, FakeDictation.last!.aborted || FakeDictation.last!.stopped]).toEqual([[], true]);
    close();
  });

  it('turns the mic off with a draft on its way, and forgets a press of it whose release never comes', async () => {
    const { composer, mic, hold, type, box, cover, close } = start();
    let answer = (_outcome: { refused: string }): void => {};

    composer.drafts.register(
      { kind: 'new-work-item', label: 'First message', placeholder: () => '', button: () => null, note: () => null, chips: () => null, cancel: () => null, dictates: true, ready: () => true, send: () => new Promise((resolve) => {
          answer = resolve;
        }), dropsOnLeave: false, opened: () => {}, fields: () => ({}), closed: () => {} },
      () => () => {},
    );
    cover('new:p');
    await flush();
    type('the first message');
    expect(mic().disabled).toBe(false);
    hold();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    FakeDictation.last!.end();
    await flush();
    expect([mic().disabled, composer.frozen(), composer.micHeld()]).toEqual([true, true, false]);

    // The disabled mic got no release; once the draft can be edited again, the hold-to-talk key takes a press.
    answer({ refused: 'No.' });
    await flush();
    expect(mic().disabled).toBe(false);
    expect(composer.micKey.down()).toBe(true);
    close();
  });

  it('shows the cancel look slid clearly away, and released there sends nothing, keeps the words in the box', async () => {
    const { mic, hold, pointer, type, box, sends, line, close } = start();

    type('draft');
    hold(0, 0, 0);
    FakeDictation.last!.hear(['scratch that', true], ['too', false]);
    pointer('pointermove', 100, 100);
    await flush();
    expect([mic().className, line()]).toEqual(['mic listening cancel', t('conversation.hold.keep.note')]);
    expect(mic().querySelector('.codicon-close')).not.toBeNull();

    // Back over the mic, a release would send again.
    pointer('pointermove', 10, 10);
    await flush();
    expect(line()).toBe(null);
    pointer('pointermove', 100, 100);
    pointer('pointerup', 100, 100, 500);
    await flush();
    expect([box.value, sends, FakeDictation.last!.aborted, line(), mic().className]).toEqual(['draft scratch that too', [], true, null, 'mic off']);
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft scratch that too');
    close();
  });

  it('keeps the words unsent, with why, when released while a message is on its way, however late the last ones come, and sends the next hold', async () => {
    FakeDictation.trails = true;

    const { box, type, clickSend, hold, pointer, sends, answer, error, close } = start(true);

    type('typed');
    clickSend();
    hold();
    pointer('pointerup');
    await answer();
    FakeDictation.last!.hear(['spoken', true]);
    FakeDictation.last!.end();
    await flush();
    expect([sends.length, box.value, error()]).toEqual([1, 'spoken', t('conversation.hold.waits.error')]);
    hold();
    FakeDictation.last!.hear(['more', true]);
    pointer('pointerup');
    FakeDictation.last!.end();
    await flush();
    expect(sends.at(-1)).toMatchObject({ text: 'spoken more' });
    FakeDictation.trails = false;
    close();
  });

  it('ends a hold unsent when a message comes back into its box, and leaves one in another box alone', async () => {
    const { composer, box, type, clickSend, hold, pointer, line, sends, answer, close } = start(true);

    type('typed');
    clickSend();
    hold();
    FakeDictation.last!.hear(['spoken', true]);
    composer.giveBack('2', 'other', 'Why.');
    expect(line()).toBeNull();
    expect(FakeDictation.last!.aborted).toBe(false);
    await answer('The session ended.');
    expect([box.value, FakeDictation.last!.aborted]).toEqual(['typed\n\nspoken', true]);
    pointer('pointerup');
    await flush();
    expect([sends.length, box.value]).toEqual([1, 'typed\n\nspoken']);

    // Esc has nothing left to put back, so the message stays.
    composer.micKey.down();
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    composer.micKey.held!();
    composer.giveBack('1', 'returned', 'Why.');
    composer.micKey.cancel();
    expect(box.value).toBe('typed\n\nspoken\n\nreturned');
    close();
  });

  it('sends the box when held while dictation is on, and slid away from, leaves dictation on as it was', async () => {
    const { mic, hold, pointer, click, box, sends, line, close } = start();

    click(0);
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['first part', true]);
    hold();
    await flush();
    expect([mic().className, line()]).toEqual(['mic listening held', null]);
    pointer('pointermove', 100, 100);
    pointer('pointerup', 100, 100);
    await flush();
    expect([sends, box.value, mic().className, line(), FakeDictation.last!.stopped, FakeDictation.last!.aborted]).toEqual([[], 'first part', 'mic listening', null, false, false]);

    FakeDictation.last!.hear(['first part', true], ['and the rest', true]);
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
    FakeDictation.last!.hear(['open the logs', true]);
    FakeDictation.last!.end();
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
    FakeDictation.last!.hear(['keep this', true], ['too', false]);
    FakeDictation.last!.fail('network');
    await flush();
    expect([box.value, error(), mic().className, line()]).toEqual(['keep this too', 'Dictation stopped: the speech service was lost.', 'mic off', null]);
    pointer('pointerup');
    await flush();
    expect([sends, FakeDictation.made.length]).toEqual([[], 1]);
    close();
  });

  it('stops dictation a hold started when the browser takes the touch, keeping its words with why', async () => {
    const { pointer, box, sends, error, close } = start();

    pointer('pointerdown');
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    FakeDictation.last!.hear(['and more', false]);
    pointer('pointercancel');
    await flush();
    expect([box.value, error(), sends, FakeDictation.last!.aborted]).toEqual(['and more', holdLost(t('conversation.holdLost.touch.error'), false), [], true]);
    close();
  });

  it('stops dictation a press started when the browser takes the touch before it is a hold, with why', async () => {
    const { pointer, mic, box, error, sends, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.hear(['some words', false]);
    pointer('pointercancel');
    await flush();
    expect([mic().className, box.value, error(), sends, FakeDictation.last!.aborted]).toEqual(['mic off', 'some words', holdLost(t('conversation.holdLost.touch.error'), false), [], true]);
    close();
  });

  it('sends nothing when released while the page is offline, and says the words stay in the box', async () => {
    const { hold, pointer, show, box, sends, error, close } = start();

    hold();
    FakeDictation.last!.hear(['while offline', true]);
    show({ connected: false });
    pointer('pointerup');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'while offline', t('conversation.hold.offline.error')]);
    close();
  });

  it('shows the cancel look at the threshold for a press slid away before it, and released there sends nothing', async () => {
    const { mic, pointer, box, sends, line, close } = start();

    pointer('pointerdown');
    FakeDictation.last!.hear(['never mind', true]);
    pointer('pointermove', 100, 100);
    vi.advanceTimersByTime(HOLD_PRESS_MS);
    await flush();
    expect([mic().className, line()]).toEqual(['mic listening cancel', t('conversation.hold.keep.note')]);
    pointer('pointerup', 100, 100);
    await flush();
    expect([sends, box.value]).toEqual([[], 'never mind']);
    close();
  });

  it('sends nothing when the session changed under the hold, its words left in the box with why', async () => {
    const { hold, pointer, show, box, sends, error, close } = start();

    hold();
    FakeDictation.last!.hear(['for the first session', true]);
    show({ session: session({ id: 's2' }) });
    pointer('pointerup');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'for the first session', holdLost(t('conversation.holdLost.moved.error'), false)]);
    close();
  });

  it('says the words stay in the box when released offline with only words still being heard', async () => {
    const { hold, pointer, show, box, sends, error, close } = start();

    hold();
    FakeDictation.last!.hear(['still changing', false]);
    show({ connected: false });
    pointer('pointerup');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'still changing', t('conversation.hold.offline.error')]);
    close();
  });

  it("logs the end of a hold's dictation as the hold's when the session stops taking messages under it", async () => {
    const { hold, show, close } = start();

    hold();
    FakeDictation.last!.hear(['words', false]);
    show({ session: session({ conversation: 'none' }) });
    await flush();
    expect(FakeDictation.last!.aborted).toBe(true);
    close();
  });

  it('ends the hold when the session stops taking messages, so a later press starts a new one', async () => {
    const { hold, pointer, show, box, sends, close } = start();

    hold();
    FakeDictation.last!.hear(['first', true]);
    FakeDictation.last!.end();
    show({ session: session({ conversation: 'none' }) });
    await flush();
    expect([document.querySelector('button.mic'), box.value]).toEqual([null, '']);

    show({ session: session() });
    await flush();
    expect(box.value).toBe('first');
    hold();
    FakeDictation.last!.hear(['second', true]);
    pointer('pointerup');
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['first second']);
    close();
  });
});

describe("the on-screen keyboard and the composer's mic", () => {
  const press = (mic: HTMLElement, pointerType: string): void => {
    for (const type of ['pointerdown', 'pointerup']) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });

      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
      mic.dispatchEvent(event);
    }
  };

  it.each([
    ['closes when a finger starts dictation, so Send does not bring it back', 'touch', false],
    ['closes when a pen starts dictation', 'pen', false],
    ['stays with a mouse, so Enter still sends', 'mouse', true],
  ])('%s', (_name, pointerType, focused) => {
    const { box, mic, close } = start();

    box.focus();
    press(mic(), pointerType);
    FakeDictation.last!.hear(['fix the', true]);
    expect([FakeDictation.last!.stopped, box.value, document.activeElement === box]).toEqual([false, 'fix the', focused]);
    close();
  });
});

describe('Send while dictated words trail the speech', () => {
  const trailing = (held = false) => {
    const all = start(held);

    FakeDictation.trails = true;
    return all;
  };

  it("sends a released hold's words once the last ones come, though none had come before the release, and once for a second Send meanwhile", async () => {
    const { hold, pointer, sends, box, mic, close } = trailing();

    hold();
    FakeDictation.last!.listen();
    pointer('pointerup');
    await flush();
    expect([sends, FakeDictation.last!.stopped, mic().className]).toEqual([[], true, 'mic off']);
    expect(document.querySelector('button.send')!.getAttribute('aria-busy')).toBe('true');
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    FakeDictation.last!.hear(['fix the login', true]);
    FakeDictation.last!.end();
    await flush();
    expect(sends.map((one) => [one['text'], one['dictated']])).toEqual([['fix the login', true]]);
    expect([box.value, document.querySelector('button.send')!.getAttribute('aria-busy')]).toEqual(['', null]);
    close();
  });

  it('sends what was typed with the last words on Enter', async () => {
    const { click, type, sends, box, close } = trailing();

    type('Please');
    click(0);
    FakeDictation.last!.hear(['fix the', false]);
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await flush();
    expect(sends).toEqual([]);
    FakeDictation.last!.hear(['fix the login', true]);
    FakeDictation.last!.end();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['Please fix the login']);
    close();
  });

  it.each([
    ['the session changes after the release', ({ show }: ReturnType<typeof start>) => show({ session: session({ id: 's2', launch: 'L2' }) }), t('conversation.voice.sendChanged.error')],
    ['a draft takes the place of the reply', ({ cover }: ReturnType<typeof start>) => cover('new'), null],
  ])('sends nothing when %s, and the words are kept', async (_name, change, said) => {
    const all = trailing();
    const { hold, pointer, sends, error, close } = all;

    hold();
    const run = FakeDictation.last!;

    run.hear(['fix the', false]);
    pointer('pointerup');
    await flush();
    change(all);
    await flush();
    run.hear(['fix the login', true]);
    run.end();
    await flush();
    expect(sends).toEqual([]);
    if (said !== null) expect([all.box.value, error()]).toEqual(['fix the login', said]);
    close();
  });

  it.each([
    ['listens', false],
    ['paused by itself', true],
  ])('ends a hold whose dictation %s when an input method changes the text with no beforeinput, so its release sends nothing', async (_name, paused) => {
    const { hold, pointer, sends, box, mic, type, close } = trailing();

    hold();
    FakeDictation.last!.hear(['fix the', true], ['login', false]);
    if (paused) FakeDictation.last!.end();
    type(`${box.value}, please`);
    pointer('pointerup');
    await flush();
    expect(mic().className).toBe('mic off');
    expect([sends, box.value]).toEqual([[], paused ? 'fix the login, please' : 'fix the, please login']);
    close();
  });

  it('shows the message with the words so far at the press, the box empty, takes the last words there, and sends it once', async () => {
    const { composer, click, clickSend, type, sends, answer, box, close } = trailing(true);
    const shown = (): string[] => composer.pending().map((one) => one.text);

    type('Please');
    click(0);
    FakeDictation.last!.hear(['fix the', false]);
    clickSend();
    expect([shown(), box.value, composer.get().live, sends]).toEqual([['Please fix the'], '', '', []]);
    const { id } = composer.pending()[0]!;

    FakeDictation.last!.hear(['fix a', false]);
    expect(shown()).toEqual(['Please fix a']);
    FakeDictation.last!.hear(['fix the login', true], ['today', false]);
    expect(shown()).toEqual(['Please fix the login today']);
    clickSend();
    FakeDictation.last!.end();
    await flush();
    expect(sends.map((one) => [one['text'], one['dictated']])).toEqual([['Please fix the login today', true]]);
    expect(composer.pending().map((one) => [one.id, one.text])).toEqual([[id, 'Please fix the login today']]);
    await answer();
    expect([box.value, sends.length]).toEqual(['', 1]);
    close();
  });

  it('keeps what is typed while the last words come for the next message, below a message that comes back', async () => {
    const { composer, click, clickSend, type, sends, answer, box, error, close } = trailing(true);
    const send = async (words: string): Promise<void> => {
      click(0);
      FakeDictation.last!.hear([words, false]);
      clickSend();
      await flush();
    };

    await send('first');
    type('next');
    FakeDictation.last!.hear(['first one', true]);
    FakeDictation.last!.end();
    await flush();
    expect([sends.map((one) => one['text']), box.value]).toEqual([['first one'], 'next']);
    await answer();
    type('');

    await send('second');
    type('later');
    FakeDictation.last!.fail('network');
    await flush();
    expect([sends.length, box.value, error(), composer.get().sending]).toEqual([1, 'second\n\nlater', 'Dictation stopped: the speech service was lost.', false]);
    expect(composer.pending().filter((one) => one.text === 'second')).toEqual([]);
    close();
  });

  it('keeps the message as the draft while its last words come, so a reload shows it, until something new is typed', () => {
    const { click, clickSend, type, close } = trailing();

    type('Please');
    click(0);
    FakeDictation.last!.hear(['fix the', false]);
    clickSend();
    FakeDictation.last!.hear(['fix the login', true]);
    expect([draftOf('1'), isDictated('1')]).toEqual(['Please fix the login', true]);
    type('next');
    FakeDictation.last!.hear(['fix the login', true], ['today', true]);
    expect(draftOf('1')).toBe('next');
    close();
  });

  it('keeps words that may still change with the draft when the page closes before the last ones came', async () => {
    const { click, clickSend, close } = trailing();

    click(0);
    FakeDictation.last!.hear(['fix the', false]);
    clickSend();
    expect([draftOf('1'), isDictated('1')]).toEqual(['fix the', true]);
    FakeDictation.last!.hear(['fix the login', false]);
    expect(draftOf('1')).toBe('fix the login');
    close();
    await flush();
    expect([draftOf('1'), isDictated('1')]).toEqual(['fix the login', true]);
  });

  it('keeps only what was typed since as the draft when the page closes before the last words came', async () => {
    const { click, clickSend, type, close } = trailing();

    click(0);
    FakeDictation.last!.hear(['fix the', false]);
    clickSend();
    type('next');
    close();
    await flush();
    expect(draftOf('1')).toBe('next');
  });

  it('takes no dictation until the last words came', async () => {
    const { click, clickSend, mic, close } = trailing(true);

    click(0);
    FakeDictation.last!.hear(['first', false]);
    clickSend();
    const off = (): boolean => mic().disabled || mic().getAttribute('aria-disabled') === 'true';

    await flush();
    expect(off()).toBe(true);
    click(0);
    expect(FakeDictation.made).toHaveLength(1);
    FakeDictation.last!.hear(['first', true]);
    FakeDictation.last!.end();
    await flush();
    expect(off()).toBe(false);
    click(0);
    expect(FakeDictation.made).toHaveLength(2);
    close();
  });

  it('sends nothing when dictation fails before the last words, keeping those heard with why, and the next Send sends them', async () => {
    const { hold, pointer, sends, box, error, clickSend, close } = trailing();

    hold();
    FakeDictation.last!.hear(['fix the', false]);
    pointer('pointerup');
    await flush();
    FakeDictation.last!.fail('network');
    await flush();
    expect([sends, box.value, error()]).toEqual([[], 'fix the', 'Dictation stopped: the speech service was lost.']);
    clickSend();
    await flush();
    expect(sends.map((one) => one['text'])).toEqual(['fix the']);
    close();
  });
});
