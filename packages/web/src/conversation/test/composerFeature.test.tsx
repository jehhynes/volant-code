import type { PlaceView } from '../placeChip.js';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Shown as Page } from '../../test/pageFixtures.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import { failureOf } from '../../connection/request.js';
import type { Answer } from '../../connection/request.js';
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { mount } from '../../shell/island.js';
import { pageLayout } from '../../shell/pageLayout.js';
import { WORKING_MS } from '../../shell/readDelay.js';
import { Store } from '../../shell/store.js';
import { toast } from '../../shell/toast.js';
import { quietVoice } from '../pageVoice.js';
import { FAKE_PAUSED, FakeDictation, fakeDictation } from '../../test/fakeDictation.js';
import { message, HARNESSES, scope, sendAnswer, session } from '../../test/pageFixtures.js';
import { composerFeature, HOLD_WAITS, SENT_NOTE_MS } from '../composerFeature.js';
import { HIDDEN_STOP, SEND_CHANGED, SESSION_STOP } from '../dictation.js';
import { draftOf, keepKindDraft, keepOpenKind } from '../drafts.js';
import type { DraftKindSpec, DraftOutcome } from '../kindDrafts.js';
import { COMPOSER_MIC_TIPS, MIC_LISTENING_TIP, MIC_OFF_TIP } from '../voiceControls.js';
import { keyOf } from '../../test/pageKeys.js';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import { registerFileIconLoader, resetFileIcons } from '../../files/fileIcons.js';

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

/** A route the composer called: its name, the input it sent, and, while it is held, its answer. */
interface Called {
  route: string;
  body: Record<string, unknown>;
  answer(value: unknown): void;
  fail(status: number, error: string): void;
}

type Reply = { value: unknown } | { failed: Answer };

/** What the composer reads of the session and the connection, which the test's own slice holds. */
type Shown = Pick<Page, 'key' | 'connected' | 'scope' | 'session' | 'items'>;

interface Options {
  /** What the composer reads of the tab choice. */
  page?: { homeShown?(): boolean; homeChosen?(): boolean; showHome?(): void };
  /** Whether the page has the phone's layout. */
  phone?: boolean;
  fetch?: typeof globalThis.fetch;
  /** The routes whose answers wait until the test gives them; null answers every one at once. */
  hold?: RegExp | null;
  /** Answers by route name; a send not held is taken, and any other route is refused. */
  answers?: Record<string, Reply>;
  /** Where the shown work item runs, for the composer's chip; none when left out. */
  place?: PlaceView;
}

/** A fetch whose answers wait until the test gives them; a request its signal ends fails. */
function heldFetch() {
  const waiting: Array<{ url: string; body: unknown; type: string | undefined; answer(status: number, body: unknown): void }> = [];
  const fetch = vi.fn(
    (url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        waiting.push({ url, body: init?.body, type: (init?.headers as Record<string, string> | undefined)?.['Content-Type'], answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })) });
      }),
  );

  return { fetch: fetch as unknown as typeof globalThis.fetch, waiting };
}

/**
 * A composer over the session `patch` gives, which `page.show` changes as the stream does, the note above it drawn as the page's tree does on each change
 * of the session and of New session in this work item…'s draft. Each route it calls is recorded by name; the routes `hold` names wait until the
 * test answers them (sends by default). The page's toast shows what the composer says.
 */
function start(patch: Partial<Shown> = {}, { fetch = vi.fn(), hold = /^send$/, answers = {}, page: reads = {}, phone = false, place }: Options = {}) {
  const host = document.createElement('div');
  const note = document.createElement('div');
  const toastHost = document.createElement('div');
  const closing = new AbortController();
  const calls: Called[] = [];
  const pending: Called[] = [];
  const store = new Store();
  const initial: Shown = { key: 'pk', connected: true, scope, session: session(), items: [], ...patch };
  // The session and the connection change apart, each with its own notice, as their owners' slices do.
  const shownSession = store.own<'shownSession', Pick<Shown, 'scope' | 'session' | 'items'>>('shownSession', { scope: initial.scope, session: initial.session, items: initial.items });
  const shownConnection = store.own<'shownConnection', Pick<Shown, 'key' | 'connected'>>('shownConnection', { key: initial.key, connected: initial.connected });
  const page = {
    get state(): Shown {
      return { ...shownSession.get(), ...shownConnection.get() };
    },
    /** The page shows another state of the session or the connection, as a stream event gives it. */
    show: (change: Partial<Shown>): void => {
      const { key, connected, ...rest } = change;

      if (Object.keys(rest).length > 0) shownSession.set({ ...shownSession.get(), ...rest });
      if (key !== undefined || connected !== undefined) shownConnection.set({ ...shownConnection.get(), ...(key === undefined ? {} : { key }), ...(connected === undefined ? {} : { connected }) });
    },
  };
  // The page's layout, whose root takes its classes.
  const layoutRoot = document.createElement('div');
  const layout = pageLayout(store, layoutRoot, { wanted: () => 1 }, () => phone);
  const toastBox = toast(toastHost);
  let ops = 0;
  let taken = 0;
  // The page's choices of a work item or session, which only New session in this work item… and the `@` list consult.
  let chosen = 0;
  const selection = { choice: () => chosen, latest: (one: number) => one === chosen, followCurrent: () => {}, wanted: () => 1, placeholder: () => null, subscribe: () => () => {} };
  const route = (declared: { path: string }, body: Record<string, unknown>) =>
    new Promise((resolve) => {
      const name = declared.path.slice(declared.path.lastIndexOf('/') + 1);
      const called: Called = {
        route: name,
        body,
        answer: (value) => resolve({ value }),
        fail: (status, error) => resolve({ failed: { status, body: { error }, failure: failureOf(status) } }),
      };

      calls.push(called);

      if (hold?.test(name) === true) {
        pending.push(called);
      } else if (answers[name] !== undefined) {
        resolve(answers[name]);
      } else if (name === 'send') {
        called.answer(sendAnswer(`m${++taken}`));
      } else {
        called.fail(404, `No answer for ${name}.`);
      }
    });

  document.body.append(note, host);

  const composer = composerFeature(
    {
      store,
      host,
      server: {
        requests: { ...timers, fetch },
        callRoute: ((declared: { path: string }, input: Record<string, unknown>) => route(declared, input)) as never,
        callRetrying: ((declared: { path: string }, build: () => Record<string, unknown>) => route(declared, build())) as never,
        newOp: () => `op-${++ops}`,
      },
      signal: closing.signal,
      voice: { ...quietVoice(), provider: () => fakeDictation },
    },
    {
      session: { scope: () => shownSession.get().scope, session: () => shownSession.get().session, items: () => shownSession.get().items, subscribe: shownSession.subscribe as never },
      connection: { connected: () => shownConnection.get().connected, key: () => keyOf(shownConnection.get().key), state: () => 'live', check: () => {}, subscribe: (listener) => shownConnection.subscribe(() => listener()) },
      selection,
      layout,
      tabs: { homeShown: reads.homeShown ?? (() => true), homeChosen: reads.homeChosen ?? reads.homeShown ?? (() => true), showHome: reads.showHome ?? (() => {}) },
      cards: { chip: () => ({ count: 0, hidden: true, go: () => {} }), subscribe: () => () => {} },
      parts: () => ({ links: { pool: { row: () => null } } }),
      place: () => place ?? null,
    },
  );
  // The page's dialog host, where the question before a choice discards a draft's message shows.
  const dialog = document.createElement('div');
  const drawNote = (): void => {
    mount(note, composer.draftNote());
    mount(dialog, composer.LeaveAsk());
  };

  // The page's tree draws the note again on any slice's change, a kind's own choices included.
  store.changes([]).subscribe(drawNote);
  drawNote();

  const close = (): void => {
    closing.abort();
    toastBox.close();
    host.remove();
    note.remove();
  };

  // A test that fails before its close() would leave the composer taking the next test's file drops through this test's fetch.
  onTestFinished(close);

  const box = host.querySelector('textarea')!;
  const type = (text: string): void => {
    box.value = text;
    box.dispatchEvent(new Event('input'));
  };

  return {
    host,
    note,
    composer,
    page,
    layout,
    layoutRoot,
    calls,
    pending,
    /** The refusal the toast shows, or null. */
    error: (): string | null => (toastBox.current()?.tone === 'danger' ? toastBox.current()!.text : null),
    /** What the toast says that is no refusal, or null. */
    said: (): string | null => (toastBox.current()?.tone === 'default' ? toastBox.current()!.text : null),
    box,
    type,
    /** Types `text` into the box as the operator does, the caret at its end. */
    typeIn: (text: string): void => {
      box.value = text;
      box.setSelectionRange(text.length, text.length);
      box.dispatchEvent(new Event('input'));
    },
    /** Presses a key in the box; false when the composer marked it used. */
    key: (name: string, init: KeyboardEventInit = {}): boolean => box.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })),
    /** The inputs of the sends made so far. */
    sends: () => calls.filter((one) => one.route === 'send').map((one) => one.body),
    /** The page chooses another work item or session, as a click in the list does. */
    choose: (): void => {
      chosen += 1;
      composer.leave();
    },
    dialog,
    /** The operator chooses a session in the header's dropdown, as the selection's commands do: asked first while the draft holds a message. */
    pickSession(): void {
      const pick = (): void => {
        if (composer.mayLeave(pick)) composer.leave();
      };

      pick();
    },
    send: () => host.querySelector<HTMLButtonElement>('button.send')!,
    mic: () => host.querySelector<HTMLButtonElement>('button.mic'),
    menu: () => host.querySelector<HTMLElement>('.composer-menu')!,
    close,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  FakeDictation.on = false;
  FakeDictation.made = [];
});

describe('the composer', () => {
  it('sends what was typed on Enter to the session shown, empties the box at once with Send off until the server answers, and drops its draft once taken', async () => {
    const { box, type, send, pending, host, close } = start();

    expect(send().disabled).toBe(true);
    type('fix the bug');
    expect(send().disabled).toBe(false);
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 1: 'fix the bug' });

    // Shift+Enter adds a line, so it sends nothing.
    const newLine = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });

    box.dispatchEvent(newLine);
    expect(newLine.defaultPrevented).toBe(false);
    expect(pending).toHaveLength(0);
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(pending.map((one) => one.body)).toMatchObject([{ scopeGen: 3, opId: 'op-1', sessionId: 's', launch: 'L', text: 'fix the bug' }]);
    expect([box.value, box.readOnly, host.classList.contains('sending'), send().disabled]).toEqual(['', false, false, true]);
    // A reload before the answer finds the message again.
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 1: 'fix the bug' });

    pending[0]!.answer({ message: message('m1', 1, { text: 'fix the bug' }) });
    await flush();
    expect(box.value).toBe('');
    expect(localStorage.getItem('volant.drafts')).toBe('{}');
    close();
  });

  it('keeps a permission mode that restarts the session in the tinted chip, says so above the box, and on Send sends it with the message as one operation; an empty box sends nothing', async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const modes = { current: 'auto', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart: true, refusal: null };
    const { host, pending, page, send, type, box, sends } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: modes }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };
    const look = () => ({ line: host.querySelector('.composer-ahead')?.textContent ?? null, held: host.querySelector('.mp-chip-field.mp-held') !== null, tip: send().dataset['tip'], disabled: send().disabled });

    await click('[data-action="model-picker"]');
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    expect(pending).toHaveLength(0);
    // The restart waits for a message.
    expect(look()).toEqual({ line: 'Your next message restarts this session with Accept edits permissions.Undo', held: true, tip: 'Send (Enter)', disabled: true });
    type('Push it.');
    expect(look().tip).toBe('Send and restart this session');
    act(() => send().click());
    await flush();
    // One operation: the message carries the choice, which the server applies before typing it.
    expect(sends()).toEqual([expect.objectContaining({ sessionId: 's', launch: 'L', text: 'Push it.', choice: { permissionMode: 'acceptEdits' } })]);
    expect([box.value, box.readOnly]).toEqual(['', false]);
    // Undo comes too late.
    expect(host.querySelector<HTMLButtonElement>('[data-action="held-undo"]')!.disabled).toBe(true);
    pending[0]!.answer({ message: message('m1', 1, { text: 'Push it.' }) });
    await flush();
    // The session relaunches on the change: the operation stays until the page shows its message delivered.
    act(() => page.show({ session: session({ state: 'idle', harness: 'claude', launch: 'L2', model: view, permissionMode: { ...modes, current: 'acceptEdits' } }) }));
    await flush();
    expect([box.value, look().line, look().held]).toEqual(['', null, false]);
    await click('[data-action="model-picker"]');
    expect(document.querySelector('.mp-frozen-on')).not.toBeNull();
    await click('[data-action="model-picker"]');
    act(() => page.show({ items: [message('m1', 1, { text: 'Push it.', delivery: 'sent' })] }));
    await flush();
    expect(sends()).toHaveLength(1);
  });

  it("sends a message with the chip's change and the consent its line showed as one operation; one with no answer goes again as it went; one given back returns to the box with why, the change still waiting for an ordinary Send", async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const modes = { current: 'auto', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart: true, refusal: null };
    const { host, pending, send, type, box, sends, composer, error } = start(
      { session: session({ state: 'running', background: { agents: 0, shells: 1, other: 0 }, harness: 'claude', model: view, permissionMode: modes }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };
    const line = () => host.querySelector('.composer-ahead')?.textContent ?? null;

    await click('[data-action="model-picker"]');
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    await click('[data-action="model-picker"]');
    expect(line()).toBe('Your next message restarts this session with Accept edits permissions. This ends its background work (1 shell).Undo');
    type('Push it.');
    act(() => send().click());
    await flush();
    expect(sends()).toEqual([expect.objectContaining({ text: 'Push it.', choice: { permissionMode: 'acceptEdits' }, endsBackgroundWork: true })]);
    // No answer: the chip keeps the operation, and Send sends it again as it went, whatever the box holds now.
    pending[0]!.fail(503, 'The server did not answer.');
    await flush();
    expect(line()).toBe('Your last Send got no answer, so it may have gone. Send tries it again as it went, never twice.Undo');
    expect(send().dataset['tip']).toBe('Send again');
    type('Something else.');
    act(() => send().click());
    await flush();
    expect(sends()[1]).toEqual(sends()[0]);
    pending[1]!.answer({ message: message('m1', 1, { text: 'Push it.' }) });
    await flush();
    // The box changed since, so it keeps what it holds.
    expect(box.value).toBe('Something else.');
    // The server gives the message back: its text returns below the box with why, and Send sends the box as it stands with the change.
    composer.notSent(message('m1', 9, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: 'Push it.' }), 'The session ended.', false);
    await flush();
    expect(box.value).toBe('Something else.\n\nPush it.');
    expect(error()).toBe('The session ended.');
    expect([line(), send().dataset['tip']]).toEqual(['Your next message restarts this session with Accept edits permissions. This ends its background work (1 shell).Undo', 'Send and restart this session']);
    act(() => send().click());
    await flush();
    expect(sends()[2]).toMatchObject({ text: 'Something else.\n\nPush it.', choice: { permissionMode: 'acceptEdits' }, endsBackgroundWork: true });
    expect(sends()[2]!.opId).not.toBe(sends()[0]!.opId);
  });

  it("gives a recovered Send's message back above the edited box on a definite refusal, by its answer or by a not-sent event before it", async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const modes = { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null };
    const { pending, send, type, box, sends, composer, error } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: modes }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };
    /** Sends `text` with Accept edits waiting, loses the answer, edits the box to `edited` and sends again, which recovers the first Send. */
    const recover = async (text: string, edited: string) => {
      await click('[data-action="model-picker"]');
      await click('[data-action="permission-menu"]');
      await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
      await click('[data-action="model-picker"]');
      type(text);
      act(() => send().click());
      await flush();
      pending.at(-1)!.fail(503, 'The server did not answer.');
      await flush();
      type(edited);
      act(() => send().click());
      await flush();
      expect(sends().at(-1)).toMatchObject({ text, choice: { permissionMode: 'acceptEdits' } });
    };

    // Refused by its answer.
    await recover('Push it.', 'Something else.');
    pending.at(-1)!.fail(409, 'Claude refused the mode.');
    await flush();
    expect([box.value, error()]).toEqual(['Push it.\n\nSomething else.', 'Claude refused the mode.']);

    // Refused by a not-sent event that came before its answer.
    type('');
    await recover('Ship it.', 'Other words.');
    composer.notSent(message('m5', 5, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: 'Ship it.' }), 'The session ended.', false);
    pending.at(-1)!.answer({ message: message('m5', 5, { text: 'Ship it.' }) });
    await flush();
    expect([box.value, error()]).toEqual(['Ship it.\n\nOther words.', 'The session ended.']);
  });

  it("keeps a refused message once in the draft of a work item left before the refusal came", async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const modes = { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null };
    const { pending, send, type, box, page } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: modes }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };

    await click('[data-action="model-picker"]');
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    await click('[data-action="model-picker"]');
    type('Push it.');
    act(() => send().click());
    await flush();
    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 }, session: session({ id: 's2' }) });
    pending.at(-1)!.fail(409, 'Claude refused the mode.');
    await flush();
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('Push it.');
    page.show({ scope: { ...scope, scopeGen: 5 }, session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: modes }) });
    expect(box.value).toBe('Push it.');
  });

  it("sends dictated words alone with the chip's change, as Send does", async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const { sends, composer } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null } }) },
      { hold: null, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };

    await click('[data-action="model-picker"]');
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    await composer.sendWords(composer.keyOf(1), 's', 'Ship it.');
    expect(sends()).toEqual([expect.objectContaining({ text: 'Ship it.', dictated: true, choice: { permissionMode: 'acceptEdits' } })]);
  });

  it("gives dictated words refused with the chip's change back to the box with why, the change still waiting, and never empties an identical draft they were not in", async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const { sends, composer, box, type, pending, send, host, page, error } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null } }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };
    const acceptEdits = async () => {
      await click('[data-action="model-picker"]');
      await click('[data-action="permission-menu"]');
      await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
      await click('[data-action="model-picker"]');
    };

    await acceptEdits();

    const words = composer.sendWords(composer.keyOf(1), 's', 'Ship it.');

    await flush();
    pending[0]!.fail(409, 'Claude refused the mode.');
    await words;
    // The words were never in the box: they come back to it with why, and Send sends the box with the change, then empties it.
    expect([box.value, error()]).toEqual(['Ship it.', 'Claude refused the mode.']);
    expect(host.querySelector('.composer-ahead')?.textContent).toBe('Your next message switches this session to Accept edits permissions.Undo');
    act(() => send().click());
    await flush();
    expect(sends()[1]).toMatchObject({ text: 'Ship it.', dictated: true, choice: { permissionMode: 'acceptEdits' } });
    pending[1]!.answer({ message: message('m1', 1, { text: 'Ship it.' }) });
    await flush();
    expect(box.value).toBe('');

    // Words sent alone that equal the draft leave the draft as it is.
    type('Ship it.');
    act(() => page.show({ items: [message('m1', 1, { text: 'Ship it.', delivery: 'sent' })] }));
    await flush();
    await acceptEdits();

    const again = composer.sendWords(composer.keyOf(1), 's', 'Ship it.');

    await flush();
    pending[2]!.answer({ message: message('m2', 2, { text: 'Ship it.' }) });
    await again;
    expect(box.value).toBe('Ship it.');
  });

  it("disables Send with an empty box for a change the session takes in place, which goes with the next message", async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const { host, send, type, sends } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null } }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };

    await click('[data-action="model-picker"]');
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    expect(host.querySelector('.composer-ahead')?.textContent).toBe('Your next message switches this session to Accept edits permissions.Undo');
    expect(send().disabled).toBe(true);
    type('Go on.');
    expect(send().disabled).toBe(false);
    act(() => send().click());
    await flush();
    expect(sends()).toEqual([expect.objectContaining({ text: 'Go on.', choice: { permissionMode: 'acceptEdits' } })]);
  });

  it('holds a pick in another harness until Send, which hands off with the message as its note in the mode shown, an empty box continuing from the summary alone; Undo drops it', async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: { id: 'opus' }, switches: { model: true, effort: true, speed: false }, readOnly: null };
    const lists = { claude: { providers: [], models: [{ harness: 'claude', id: 'opus', label: 'Opus 5.5', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] }, codex: { providers: [], models: [{ harness: 'codex', id: 'gpt-a', label: 'GPT A', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] } };
    const harnesses = [{ id: 'claude', label: 'Claude', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } }, { id: 'codex', label: 'Codex', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } }];
    const { host, pending, send, type, box, key } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: { current: 'bypassPermissions', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart: false, refusal: null } }) },
      { hold: /^handoff$/, answers: { harnesses: { value: { harnesses, lists, statuses: { claude: 'ready', codex: 'ready' }, defaults: { codex: { harness: 'codex', model: { id: 'gpt-a' } } } } }, 'handoff-preview': { value: { revision: 'r1', messages: 2, tokens: 10, targets: [{ id: 'codex gpt-a', harness: 'codex', harnessLabel: 'Codex', model: 'gpt-a', modelLabel: 'GPT A', fits: true, text: 'fits' }], chosen: 'codex gpt-a' } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };
    const line = () => host.querySelector('.composer-ahead')?.textContent ?? null;
    // The rail button alone selects Codex with the model it runs there.
    const holdCodex = async () => {
      await click('[data-action="model-picker"]');
      await click('.mp-rail [data-harness="codex"]');
    };

    await flush();
    await holdCodex();
    expect([line(), host.querySelector('.mp-chip-field.mp-held .mp-closed-text')?.textContent, host.querySelector('.mp-chip-field .mp-bypass') !== null]).toEqual(['Sending continues in a new Codex session, with a summary of this one.Undo', 'GPT A', true]);
    // The session's own harness drops the handoff, as what runs there is the choice again.
    await click('.mp-rail [data-harness="claude"]');
    expect([line(), host.querySelector('.mp-held')]).toEqual([null, null]);
    await click('.mp-rail [data-harness="codex"]');
    await click('[data-action="model-picker"]');
    expect(line()).toBe('Sending continues in a new Codex session, with a summary of this one.Undo');
    expect([send().dataset['tip'], send().getAttribute('aria-label'), send().disabled]).toEqual(['Continue in a new Codex session', 'Continue in a new Codex session', false]);
    await click('[data-action="held-undo"]');
    expect([line(), host.querySelector('.mp-held')]).toEqual([null, null]);

    // Enter in an empty box sends nothing; the button continues from the summary alone.
    await holdCodex();
    key('Enter');
    expect(pending).toHaveLength(0);
    type('Run the migration tests.');
    expect(send().dataset['tip']).toBe('Send in a new Codex session');
    key('Enter');
    await flush();
    // The session's Bypass permissions, which Codex lists too, goes with it.
    expect(pending.map((one) => [one.route, one.body])).toEqual([['handoff', { scopeGen: 3, opId: 'op-1', harness: 'codex', model: 'gpt-a', note: 'Run the migration tests.', permissionMode: 'bypassPermissions', revision: 'r1' }]]);
    pending[0]!.answer({ workItemId: 1, sessionId: 's9' });
    await flush();
    expect([box.value, line()]).toEqual(['', null]);
  });

  it('shows the draft kept from a session that takes no message once a handoff waits, as Send hands it off', async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: { id: 'opus' }, switches: { model: true, effort: true, speed: false }, readOnly: null };
    const lists = { claude: { providers: [], models: [{ harness: 'claude', id: 'opus', label: 'Opus 5.5', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] }, codex: { providers: [], models: [{ harness: 'codex', id: 'gpt-a', label: 'GPT A', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] } };
    const harnesses = [{ id: 'claude', label: 'Claude', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } }, { id: 'codex', label: 'Codex', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } }];
    const { host, page, box, type } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view }) },
      { hold: /^handoff$/, answers: { harnesses: { value: { harnesses, lists, statuses: { claude: 'ready', codex: 'ready' }, defaults: { codex: { harness: 'codex', model: { id: 'gpt-a' } } } } }, 'handoff-preview': { value: { revision: 'r1', messages: 2, tokens: 10, targets: [{ id: 'codex gpt-a', harness: 'codex', harnessLabel: 'Codex', model: 'gpt-a', modelLabel: 'GPT A', fits: true, text: 'fits' }], chosen: 'codex gpt-a' } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };

    await flush();
    type('Kept draft');
    page.show({ session: session({ state: 'ended', harness: 'claude', model: view, conversation: 'none', reason: 'Open it in Claude to talk to it.' }) });
    await flush();
    expect([box.value, box.placeholder]).toEqual(['', 'Open it in Claude to talk to it.']);
    await click('[data-action="model-picker"]');
    await click('.mp-rail [data-harness="codex"]');
    expect([host.querySelector('.composer-ahead') !== null, box.value]).toEqual([true, 'Kept draft']);
  });

  it("never hands off to another model in place of a family its list no longer names, as after a permission pick on that harness", async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: { id: 'opus' }, switches: { model: true, effort: true, speed: false }, readOnly: null };
    const lists = { claude: { providers: [], models: [{ harness: 'claude', id: 'opus', label: 'Opus 5.5', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] }, codex: { providers: [], models: [{ harness: 'codex', id: 'gpt-a', label: 'GPT A', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] } };
    const harnesses = [{ id: 'claude', label: 'Claude', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto'], default: 'auto' } }, { id: 'codex', label: 'Codex', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto'], default: 'auto' } }];
    const { host } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null } }) },
      { answers: { harnesses: { value: { harnesses, lists, statuses: { claude: 'ready', codex: 'ready' }, defaults: { codex: { harness: 'codex', model: { follow: 'gone' } } } } }, 'handoff-preview': { value: { revision: 'r1', messages: 2, tokens: 10, targets: [{ id: 'codex gpt-a', harness: 'codex', harnessLabel: 'Codex', model: 'gpt-a', modelLabel: 'GPT A', fits: true, text: 'fits' }], chosen: 'codex gpt-a' } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };

    await flush();
    await click('[data-action="model-picker"]');
    // The rail only shows Codex, which has no model to run; a mode picked there holds a handoff that waits for a model.
    await click('.mp-rail [data-harness="codex"]');
    expect(host.querySelector('.composer-ahead')).toBeNull();
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    expect(host.querySelector('.composer-ahead')?.textContent).toMatch(/^Choose a model to continue in\./);
  });

  it('reads the preview again at once after a refused handoff, Send disabled until it comes, and Send then hands off the box with its revision', async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: { id: 'opus' }, switches: { model: true, effort: true, speed: false }, readOnly: null };
    const lists = { claude: { providers: [], models: [{ harness: 'claude', id: 'opus', label: 'Opus 5.5', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] }, codex: { providers: [], models: [{ harness: 'codex', id: 'gpt-a', label: 'GPT A', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' }] } };
    const harnesses = [{ id: 'claude', label: 'Claude', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto'], default: 'auto' } }, { id: 'codex', label: 'Codex', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto'], default: 'auto' } }];
    const previewOf = (revision: string) => ({ revision, messages: 2, tokens: 10, targets: [{ id: 'codex gpt-a', harness: 'codex', harnessLabel: 'Codex', model: 'gpt-a', modelLabel: 'GPT A', fits: true, text: 'fits' }], chosen: 'codex gpt-a' });
    const { host, pending, send, type, error } = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null } }) },
      { hold: /^handoff(-preview)?$/, answers: { harnesses: { value: { harnesses, lists, statuses: { claude: 'ready', codex: 'ready' } } } } },
    );
    const click = async (selector: string) => {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    };
    const line = () => host.querySelector('.composer-ahead')?.textContent ?? null;
    const asked = (route: string) => pending.filter((one) => one.route === route);

    await click('[data-action="model-picker"]');
    await click('.mp-rail [data-harness="codex"]');
    asked('handoff-preview')[0]!.answer(previewOf('r1'));
    await flush();
    await click('.mp-row[data-model="gpt-a"]');
    await click('[data-action="model-picker"]');
    type('Carry on.');
    act(() => send().click());
    await flush();
    asked('handoff')[0]!.fail(409, 'The conversation changed since its preview.');
    await flush();
    // Nothing else follows the page: the refusal itself reads the preview again, and Send waits for it.
    expect(asked('handoff-preview')).toHaveLength(2);
    expect(send().disabled).toBe(true);
    asked('handoff-preview')[1]!.answer(previewOf('r2'));
    await flush();
    expect([line(), send().disabled, error()]).toEqual(['Sending continues in a new Codex session, with a summary of this one.Undo', false, 'The conversation changed since its preview.']);
    type('Carry on, edited.');
    act(() => send().click());
    await flush();
    expect(asked('handoff')[1]!.body).toMatchObject({ note: 'Carry on, edited.', revision: 'r2', harness: 'codex' });
    expect(asked('handoff')[1]!.body['opId']).not.toBe(asked('handoff')[0]!.body['opId']);
  });

  it("shows Send as Stop while the session's turn runs and the box is empty, which interrupts the turn, and as Send again once the box holds text", async () => {
    const { type, send, page, calls, pending, error, composer } = start({ session: session({ state: 'running' }) }, { hold: /^interrupt$/ });
    const look = () => ({ label: send().getAttribute('aria-label'), tip: send().dataset['tip'], icon: send().querySelector('.codicon, .stop-square')!.className, disabled: send().disabled });

    expect(look()).toEqual({ label: 'Stop', tip: 'Stop', icon: 'stop-square', disabled: false });
    send().click();
    expect(pending.map((one) => [one.route, one.body])).toEqual([['interrupt', { scopeGen: 3, opId: 'op-1', sessionId: 's' }]]);
    // A second press while the first is on its way sends none.
    const busy = () => [send().getAttribute('aria-busy'), send().disabled, send().querySelector('.stop-square') === null];

    expect(busy()).toEqual(['true', false, true]);
    send().click();
    expect(pending).toHaveLength(1);
    // The button waits for it whatever comes to the box or the session, so a second press sends nothing either.
    composer.giveBack('1', 'returned', 'Why.');
    page.show({ session: session({ state: 'idle' }) });
    expect(busy()).toEqual(['true', false, true]);
    send().click();
    expect(calls).toHaveLength(1);
    // Another session has a Stop of its own.
    page.show({ session: session({ id: 's2', state: 'running' }) });
    type('');
    expect(busy()).toEqual([null, false, false]);
    page.show({ session: session({ state: 'running' }) });
    pending[0]!.fail(409, 'No turn runs.');
    await flush();
    expect(error()).toBe('No turn runs.');
    expect(busy()).toEqual([null, false, false]);

    // Text in the box makes it Send, which joins the turn as before.
    type('also check the docs');
    expect(look()).toEqual({ label: 'Send', tip: 'Send (Enter)', icon: 'codicon codicon-arrow-up', disabled: false });
    type('');
    expect(look().label).toBe('Stop');

    // No Stop once the turn ended, while only background work runs after it, or for a session with no modes known.
    for (const shown of [session({ state: 'idle' }), session({ state: 'running', background: { agents: 0, shells: 1, other: 0 } }), session({ state: 'running', modes: { active: [] } })]) {
      page.show({ session: shown });
      expect(look()).toMatchObject({ label: 'Send', disabled: true });
    }

    // An earlier session still running is stopped from its note.
    page.show({ scope: { ...scope, earlier: true }, session: session({ state: 'running' }) });
    expect(look().label).toBe('Send');
    page.show({ scope });

    // A turn waiting on the operator takes Stop too.
    page.show({ session: session({ state: 'waiting', waitingFor: 'permission', modes: { active: ['structured'] } }) });
    expect(look().label).toBe('Stop');
    expect(calls.filter((one) => one.route === 'send')).toHaveLength(0);
  });

  it('keeps the focus, the text and the selection in the box when the page draws it again', () => {
    const { composer, page, box, type, host, close } = start();

    box.focus();
    type('fix the bug now');
    box.setSelectionRange(4, 7, 'backward');
    // Stream events change what the composer draws around the box: the session's title, then its state.
    page.show({ session: session({ title: 'Renamed' }) });
    page.show({ session: session({ title: 'Renamed', state: 'running' }) });

    expect(host.querySelector('textarea')).toBe(box);
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe('fix the bug now');
    expect([box.selectionStart, box.selectionEnd, box.selectionDirection]).toEqual([4, 7, 'backward']);
    close();
  });

  it('attaches a pasted file as a chip that holds Send until it arrives, sends its path after the text, and drops a removed one, focusing the box', async () => {
    let arrive!: (response: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((resolve) => (arrive = resolve)));
    const { box, type, send, pending, host, close } = start({}, { fetch: fetch as unknown as typeof globalThis.fetch });
    const paste = (...files: File[]): void => {
      const event = new Event('paste', { cancelable: true });

      Object.defineProperty(event, 'clipboardData', { value: { files, types: ['Files'] } });
      box.dispatchEvent(event);
    };
    const chips = () => [...host.querySelectorAll<HTMLElement>('.attachment')];

    expect(host.querySelector<HTMLElement>('.attachments')!.hidden).toBe(true);
    type('see');
    paste(new File(['picture'], 'shot.png', { type: 'image/png' }));
    expect(chips().map((chip) => chip.dataset['tip'])).toEqual(['Attaching shot.png…']);
    expect(host.querySelector<HTMLElement>('.attachments')!.hidden).toBe(false);
    expect(send().disabled).toBe(true);

    arrive(new Response(JSON.stringify({ path: 'C:\\Temp\\shot.png', image: true }), { status: 200 }));
    await vi.waitFor(() => expect(chips().map((chip) => chip.dataset['tip'])).toEqual(['shot.png']));
    // A pasted picture shows its preview in place of an icon.
    expect(chips()[0]!.querySelector<HTMLImageElement>('img.attachment-preview')!.alt).toBe('shot.png');
    expect(send().disabled).toBe(false);

    // A second file, removed before it arrives: its chip goes, and its upload ends.
    const picker = host.querySelector<HTMLInputElement>('input.attach-input')!;

    Object.defineProperty(picker, 'files', { value: [new File(['notes'], 'notes.txt', { type: 'text/plain' })], configurable: true });
    picker.dispatchEvent(new Event('change'));
    expect(chips().map((chip) => chip.dataset['tip'])).toEqual(['shot.png', 'Attaching notes.txt…']);

    const upload = (fetch.mock.calls as unknown as Array<[string, RequestInit]>)[1]![1].signal!;

    host.querySelector<HTMLButtonElement>('[aria-label="Remove notes.txt"]')!.click();
    expect(chips().map((chip) => chip.dataset['tip'])).toEqual(['shot.png']);
    expect(upload.aborted).toBe(true);
    expect(document.activeElement).toBe(box);

    send().click();
    expect(pending.map((one) => one.body['text'])).toEqual(['see @"C:/Temp/shot.png"']);
    close();
  });

  it('sends a pending choice with dictated words that trail the speech, and nothing once that choice changed while Send waited', async () => {
    FakeDictation.on = true;
    FakeDictation.trails = true;
    onTestFinished(() => void (FakeDictation.trails = false));
    const modes = { current: 'auto', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart: true, refusal: null };
    const { mic, send, sends, error, box, close } = start(
      { session: session({ state: 'idle', harness: 'claude', model: { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null }, permissionMode: modes }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );
    const choose = async (mode: string): Promise<void> => {
      for (const selector of ['[data-action="model-picker"]', '[data-action="permission-menu"]', `[data-action="permission-mode"][data-mode="${mode}"]`]) {
        if (selector !== '[data-action="model-picker"]' || document.querySelector('[data-action="permission-menu"]') === null) act(() => document.querySelector<HTMLElement>(selector)!.click());
        await flush();
      }
    };
    const dictate = async (words: string): Promise<void> => {
      mic()!.click();
      FakeDictation.last!.hear([words, false]);
      act(() => send().click());
      await flush();
    };
    const finish = async (words: string): Promise<void> => {
      FakeDictation.last!.hear([words, true]);
      FakeDictation.last!.end();
      await flush();
    };

    await choose('acceptEdits');
    await dictate('push');
    await choose('bypassPermissions');
    await finish('push it');
    expect([sends(), box.value, error()]).toEqual([[], 'push it', SEND_CHANGED]);

    await dictate('to');
    await finish('to main');
    expect(sends()).toEqual([expect.objectContaining({ text: 'push it to main', choice: { permissionMode: 'bypassPermissions' } })]);
    close();
  });

  it('turns the mic on and off, through starting and listening, with the words heard put into the box and the selection left where it was', () => {
    FakeDictation.on = true;

    const { box, type, mic, page, composer, host, close } = start();

    expect(mic()!.getAttribute('aria-pressed')).toBe('false');
    expect(mic()!.dataset['tip']).toBe(MIC_OFF_TIP);
    type('fix it');
    box.setSelectionRange(1, 4, 'backward');
    mic()!.click();
    expect(FakeDictation.last!.started).toBe(true);
    expect(mic()!.dataset['tip']).toBe(COMPOSER_MIC_TIPS.starting);
    expect(mic()!.getAttribute('aria-busy')).toBe('true');

    FakeDictation.last!.listen();
    expect(mic()!.dataset['tip']).toBe(MIC_LISTENING_TIP);
    expect(mic()!.classList.contains('listening')).toBe(true);

    // Words that may still change show dimmed after the text; final ones join its end.
    FakeDictation.last!.hear(['and test', false]);
    expect(host.querySelector<HTMLElement>('.live-words')!.textContent).toBe('and test');
    expect(host.classList.contains('live-showing')).toBe(true);
    FakeDictation.last!.hear(['and test it', true]);
    expect(box.value).toBe('fix it and test it');
    expect([box.selectionStart, box.selectionEnd, box.selectionDirection]).toEqual([1, 4, 'backward']);
    expect(host.querySelector<HTMLElement>('.live-words')!.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem('volant.dictated')!)).toEqual(['1']);

    mic()!.click();
    expect(FakeDictation.last!.stopped).toBe(true);
    expect(mic()!.getAttribute('aria-pressed')).toBe('false');

    // A session the composer cannot talk to has no mic.
    page.show({ session: session({ conversation: 'read-only', reason: 'Ended.' }) });
    expect(mic()).toBeNull();
    close();
  });
});

describe("how the composer's dictation ends", () => {
  /** Starts dictation in the composer and hears `words` that may still change. */
  const dictate = (mic: () => HTMLButtonElement | null, words: string): FakeDictation => {
    mic()!.click();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear([words, false]);
    return FakeDictation.last!;
  };

  it('goes on while the connection drops, its words still joining the box, with Send held until the page is back', () => {
    FakeDictation.on = true;
    const { box, mic, send, page, error, close } = start();
    const recognition = dictate(mic, 'fix the');

    page.show({ connected: false });
    expect([recognition.aborted, recognition.stopped, mic()!.getAttribute('aria-pressed'), box.disabled]).toEqual([false, false, 'true', false]);
    recognition.hear(['fix the login', true]);
    expect(box.value).toBe('fix the login');
    expect(send().disabled).toBe(true);
    page.show({ connected: true });
    expect(send().disabled).toBe(false);
    expect(error()).toBeNull();

    // Stopped while offline, the mic goes until the page is back.
    page.show({ connected: false });
    mic()!.click();
    recognition.end();
    expect(mic()).toBeNull();
    close();
  });

  it('stops with why when the session no longer takes messages, keeping the words still being heard out of the box until it does', () => {
    FakeDictation.on = true;
    const { box, mic, page, error, close } = start();
    const recognition = dictate(mic, 'kept words');

    page.show({ session: session({ conversation: 'read-only', reason: 'Ended.' }) });
    expect(recognition.aborted).toBe(true);
    expect([box.value, box.placeholder]).toEqual(['', 'Ended.']);
    expect(error()).toBe(SESSION_STOP);
    page.show({ session: session() });
    expect(box.value).toBe('kept words');
    close();
  });

  it('stops with why when the page is hidden, keeping the words still being heard', () => {
    FakeDictation.on = true;
    const { box, mic, error, close } = start();
    const recognition = dictate(mic, 'switching apps');
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    document.dispatchEvent(new Event('visibilitychange'));
    hidden.mockRestore();
    expect(recognition.aborted).toBe(true);
    expect(box.value).toBe('switching apps');
    expect(error()).toBe(HIDDEN_STOP);
    close();
  });

  it("stops without a word when another work item opens, its words going to the first work item's draft", () => {
    FakeDictation.on = true;
    const { box, type, mic, page, error, close } = start();

    type('draft');
    const recognition = dictate(mic, 'and more');

    page.show({ scope: { ...scope, workItemId: 2 } });
    expect(recognition.aborted).toBe(true);
    expect(box.value).toBe('');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)[1]).toBe('draft and more');
    expect(error()).toBeNull();
    close();
  });

  it("says why dictation stopped listening by itself, keeping its words", () => {
    FakeDictation.on = true;
    const { box, mic, error, close } = start();
    const recognition = dictate(mic, 'cut off');

    recognition.end();
    expect(box.value).toBe('cut off');
    expect(error()).toBe(FAKE_PAUSED);
    expect(mic()!.getAttribute('aria-pressed')).toBe('false');
    close();
  });

  it("says a provider's notice, and keeps listening", () => {
    FakeDictation.on = true;
    const { mic, error, close } = start();

    mic()!.click();
    FakeDictation.last!.listen();
    FakeDictation.last!.events.notice('No words heard yet.');
    expect(error()).toBe('No words heard yet.');
    expect(mic()!.getAttribute('aria-pressed')).toBe('true');
    expect(FakeDictation.last!.stopped || FakeDictation.last!.aborted).toBe(false);
    close();
  });
});

describe('the composer and the connection', () => {
  it('is disabled with why while commands cannot go, and takes a message again once they can', () => {
    const { box, type, send, page, close } = start();

    type('fix it');
    page.show({ connected: false });
    expect(box.disabled).toBe(true);
    expect(box.placeholder).toBe('Connecting to the server…');
    expect(send().disabled).toBe(true);
    page.show({ connected: true });
    expect(box.disabled).toBe(false);
    expect(send().disabled).toBe(false);
    close();
  });
});

describe('the composer in the page\'s layout', () => {
  /** Lays the box out as a browser does: 108 px of text while it shows, none while the layout hides it; counts each measure of its height. */
  const laidOut = (box: HTMLTextAreaElement, root: HTMLElement) => {
    const measured = { count: 0 };

    Object.defineProperty(box, 'scrollHeight', {
      get: () => {
        measured.count += 1;
        return root.classList.contains('off-conversation') ? 0 : 108;
      },
    });

    return measured;
  };

  it("stops dictation when the phone's list takes the conversation's place, keeping its words, and the last words of a Stop still to come", async () => {
    FakeDictation.on = true;

    const { box, mic, layout, close } = start({}, { phone: true });
    /** Chooses the list over the work item, or the work item. */
    const list = async (on: boolean): Promise<void> => {
      layout.chooseList(on);
      await flush();
    };

    mic()!.click();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['heard', false]);
    await list(true);
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(mic()!.getAttribute('aria-pressed')).toBe('false');
    // The words still being heard join the box.
    expect(box.value).toBe('heard');
    box.value = '';
    box.dispatchEvent(new Event('input'));

    // Stop, then Back before the browser sends the words it was still hearing: they still join the box.
    await list(false);
    mic()!.click();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['first', true]);
    mic()!.click();
    await list(true);
    FakeDictation.last!.hear(['last', true]);
    expect(FakeDictation.last!.aborted).toBe(false);
    expect(box.value).toBe('first last');
    close();
  });

  it('sizes a box drawn while another tab hid it again when the conversation shows', () => {
    let home = true;
    const { box, page, layoutRoot, typeIn, composer, close } = start({}, { page: { homeShown: () => home, homeChosen: () => home } });
    const tree = document.createElement('div');
    /** The page's draw: the root's class from the composer's `hidden`, then the composer's place in the page's tree. */
    const draw = (): void => {
      layoutRoot.classList.toggle('off-conversation', composer.hidden());
      mount(tree, h(composer.Shows, null));
    };

    laidOut(box, layoutRoot);
    typeIn('one\ntwo\nthree\nfour');
    draw();
    expect(box.style.height).toBe('108px');
    home = false;
    draw();
    // A reply's session state comes while another tab shows.
    page.show({ session: session({ state: 'running' }) });
    expect(box.style.height).toBe('0px');
    home = true;
    draw();
    expect(box.style.height).toBe('108px');
    // A session change while it shows keeps its size.
    page.show({ session: session({ state: 'idle' }) });
    draw();
    expect(box.style.height).toBe('108px');
    close();
  });

  it('does not draw the box again for messages and replies the stream adds, only for a change of the session shown', () => {
    const { box, page, layoutRoot, close } = start();
    const measured = laidOut(box, layoutRoot);

    for (let i = 1; i <= 20; i++) page.show({ items: [...page.state.items, message(`m${i}`, i)] });

    expect(measured.count).toBe(0);
    page.show({ session: session({ state: 'running' }) });
    expect(measured.count).toBeGreaterThan(0);
    close();
  });
});

describe("the composer's sends", () => {
  it('sends and empties the box when storage refuses every call', async () => {
    // A browser that blocks site data throws on every call; the composer keeps nothing and still sends.
    for (const call of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, call).mockImplementation(() => {
        throw new DOMException('Access is denied.', 'SecurityError');
      });
    }

    const { box, type, key, sends, pending, error, close } = start();

    type('first words');
    key('Enter');
    await flush();
    expect(sends().map((one) => one['text'])).toEqual(['first words']);
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect(box.value).toBe('');

    // A refused send gives the text back to the box.
    type('second words');
    key('Enter');
    await flush();
    pending.shift()!.fail(409, 'The session ended.');
    await flush();
    expect(box.value).toBe('second words');
    expect(error()).toBe('The session ended.');
    close();
  });

  it('keeps a message refused before its send answered, and puts one refused after the page moved on back in its own draft', async () => {
    const { box, type, key, pending, error, composer, page, close } = start();
    const notSent = (id: string, error: string, text: string) => composer.notSent(message(id, 9, { workItemId: 1, delivery: 'not-sent', error, text }), error, false);

    type('first words');
    key('Enter');
    notSent('m1', 'The holder did not answer.', 'first words');
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect(box.value).toBe('first words');
    expect(error()).toBe('The holder did not answer.');

    type('second words');
    key('Enter');
    pending.shift()!.answer(sendAnswer('m2'));
    await flush();
    expect(box.value).toBe('');
    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    notSent('m2', 'The session ended.', 'second words');
    expect(box.value).toBe('');
    page.show({ scope: { ...scope, scopeGen: 5 } });
    expect(box.value).toBe('second words');
    expect(error()).toBe('The session ended.');
    close();
  });

  it('sends a draft that holds dictated words as dictated and a typed one as not, and stops dictation on Send', async () => {
    FakeDictation.on = true;

    const { host, box, typeIn, key, sends, pending, composer, page, close } = start();
    const mic = () => host.querySelector<HTMLElement>('button.mic')!;

    typeIn('Also,');
    mic().click();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['fix it', true]);
    expect(box.value).toBe('Also, fix it');
    key('Enter');
    await flush();
    // Send stops dictation at once, so words heard after it are not part of the message, and the server tags the message from `dictated`.
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    expect(sends().at(-1)).toEqual({ scopeGen: 3, opId: expect.any(String), sessionId: 's', launch: 'L', text: 'Also, fix it', dictated: true });

    // Refused, the box keeps its text, still dictated.
    pending.shift()!.fail(409, 'The session ended.');
    await flush();
    expect(box.value).toBe('Also, fix it');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'Also, fix it', dictated: true });

    // Taken, the box empties and its next message, typed, is not dictated.
    pending.shift()!.answer(sendAnswer('m5'));
    await flush();
    expect(box.value).toBe('');
    typeIn('typed');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'typed' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.answer(sendAnswer('m6'));
    await flush();

    // A box emptied after dictation holds no dictated words.
    mic().click();
    FakeDictation.last!.hear(['scratch that', true]);
    mic().click();
    typeIn('');
    typeIn('typed again');
    key('Enter');
    await flush();
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.answer(sendAnswer('m7'));
    await flush();

    // Dictated words belong to their work item's draft: another work item stops dictation, and its typed message is not dictated.
    mic().click();
    FakeDictation.last!.hear(['check the logs', true]);
    const first = FakeDictation.last!;

    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 }, session: session({ id: 's2' }) });
    expect(first.aborted).toBe(true);
    first.hear(['too late', true]);
    expect(box.value).toBe('');
    typeIn('two');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'two' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    pending.shift()!.answer(sendAnswer('m8'));
    await flush();
    page.show({ scope: { ...scope, scopeGen: 5 }, session: session() });
    expect(box.value).toBe('check the logs');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });
    close();
  });

  it('sends dictated words that may still change with the box, as they are, stopping dictation, and keeps them in the box when the send fails', async () => {
    FakeDictation.on = true;

    const { host, box, typeIn, key, send, sends, pending, mic, error, close } = start();
    const live = () => host.querySelector<HTMLElement>('.live-words')!;

    typeIn('Please');
    mic()!.click();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['fix the', true], ['login', false]);
    expect([send().disabled, send().dataset['tip'], send().getAttribute('aria-label')]).toEqual([false, 'Send (Enter)', 'Send']);

    // Enter sends the typed text, the final words and the words still being heard as one message, and dictation stops.
    const first = FakeDictation.last!;

    expect(key('Enter')).toBe(false);
    await flush();
    expect(sends()).toEqual([expect.objectContaining({ text: 'Please fix the login', dictated: true })]);
    expect([first.aborted, mic()!.getAttribute('aria-pressed'), live().hidden]).toEqual([true, 'false', true]);
    // Words heard after Send are not part of it.
    first.hear(['fix the', true], ['login page', true]);
    expect(box.value).toBe('');
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect(box.value).toBe('');

    // Only words still being heard, with the mic stopped and the browser not ended yet: Send takes them.
    mic()!.click();
    FakeDictation.last!.hear(['check the logs', false]);
    mic()!.click();
    expect([mic()!.getAttribute('aria-pressed'), send().disabled, live().hidden]).toEqual(['false', false, false]);
    send().click();
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });

    // Refused, the whole text stays in the box, the words that were still being heard too.
    pending.shift()!.fail(409, 'The session is busy.');
    await flush();
    expect([box.value, error()]).toEqual(['check the logs', 'The session is busy.']);

    // A recognition error keeps the words heard so far.
    typeIn('');
    mic()!.click();
    FakeDictation.last!.hear(['run the tests', false]);
    FakeDictation.last!.fail('network');
    expect([box.value, send().disabled, live().hidden]).toEqual(['run the tests', false, true]);
    close();
  });

  it('keeps a draft dictated over a reload, and a dictated message given back stays dictated', async () => {
    FakeDictation.on = true;

    const first = start();

    first.mic()!.click();
    FakeDictation.last!.hear(['check the logs', true]);
    first.close();

    // The reloaded page has the draft back, still dictated.
    const { box, key, sends, pending, composer, close } = start();
    const givenBack = (id: string, ord: number, origin: MessageView['origin'], text: string) =>
      composer.notSent(message(id, ord, { workItemId: 1, origin, delivery: 'not-sent', error: 'The holder did not answer.', text }), 'The holder did not answer.', true);

    expect(box.value).toBe('check the logs');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'check the logs', dictated: true });
    pending.shift()!.answer(sendAnswer('m5'));
    await flush();

    // A dictated message a stopped server left unsent comes back dictated; a typed one does not.
    givenBack('m9', 9, 'voice', 'run the tests');
    expect(box.value).toBe('run the tests');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'run the tests', dictated: true });
    pending.shift()!.answer(sendAnswer('m6'));
    await flush();
    givenBack('m10', 10, 'typed', 'typed words');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: 'typed words' });
    expect(sends().at(-1)).not.toHaveProperty('dictated');
    close();
  });

  it('says Sent in the toast after a send that ends off the Agent tab, and shows the Agent tab for files dropped there', async () => {
    const showHome = vi.fn();
    const { fetch, waiting } = heldFetch();
    // The tabs fold, and another tab shows.
    const { host, type, key, sends, said, close } = start({}, { fetch, hold: null, page: { showHome, homeShown: () => false } });

    type('From the status');
    key('Enter');
    await flush();
    expect(sends().map((one) => one['text'])).toEqual(['From the status']);
    // The folded tabs hide the composer off the Agent tab, so the toast says it went, not the composer's own line.
    expect(host.querySelector<HTMLElement>('.composer-sent')!.hidden).toBe(true);
    expect(said()).toBe('Sent.');
    expect(SENT_NOTE_MS).toBe(4_000);

    // Files dropped on another tab show the Agent tab, where the composer shows their chips.
    const dropped = new Event('drop', { bubbles: true, cancelable: true });

    Object.defineProperty(dropped, 'dataTransfer', { value: { types: ['Files'], files: [new File(['d'], 'report.pdf', { type: 'application/pdf' })] } });
    document.body.dispatchEvent(dropped);
    expect(dropped.defaultPrevented).toBe(true);
    expect(showHome).toHaveBeenCalledTimes(1);
    expect(waiting.map((one) => one.url)).toEqual(['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=report.pdf']);
    close();
  });

  it('says Sent in the toast under a maximized column, which covers the composer, and leaves the tab for files dropped there', async () => {
    const showHome = vi.fn();
    const { fetch } = heldFetch();
    // The column covers the Agent tab, which stays the one chosen.
    const { host, type, key, sends, said, close } = start({}, { fetch, hold: null, page: { showHome, homeShown: () => false, homeChosen: () => true } });

    type('Over the diff');
    key('Enter');
    await flush();
    expect(sends().map((one) => one['text'])).toEqual(['Over the diff']);
    expect(host.querySelector<HTMLElement>('.composer-sent')!.hidden).toBe(true);
    expect(said()).toBe('Sent.');

    const dropped = new Event('drop', { bubbles: true, cancelable: true });

    Object.defineProperty(dropped, 'dataTransfer', { value: { types: ['Files'], files: [new File(['d'], 'report.pdf', { type: 'application/pdf' })] } });
    document.body.dispatchEvent(dropped);
    expect(showHome).not.toHaveBeenCalled();
    close();
  });
});

describe('the box while a message is on its way', () => {
  /** Chooses a permission mode in the chip, which the next message carries. */
  const withChoice = async () => {
    const view = { model: 'opus', effort: null, speed: null, requested: null, switches: null, readOnly: null };
    const page = start(
      { session: session({ state: 'idle', harness: 'claude', model: view, permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto'], restart: false, refusal: null } }) },
      { hold: /^send$/, answers: { harnesses: { value: { harnesses: HARNESSES } } } },
    );

    for (const selector of ['[data-action="model-picker"]', '[data-action="permission-menu"]', '[data-action="permission-mode"][data-mode="acceptEdits"]', '[data-action="model-picker"]']) {
      act(() => document.querySelector<HTMLElement>(selector)!.click());
      await flush();
    }

    return page;
  };
  const drafts = () => JSON.parse(localStorage.getItem('volant.drafts') ?? '{}') as Record<string, string>;

  it('keeps what is typed, quoted and dictated meanwhile, and sends nothing more until the answer', async () => {
    FakeDictation.on = true;

    const { box, typeIn, key, sends, pending, composer, mic, send } = start();

    typeIn('first');
    key('Enter');
    typeIn('second');
    composer.quote('> a line');
    mic()!.click();
    FakeDictation.last!.hear(['and this', true]);
    expect(box.value).toBe('second\n\n> a line and this');
    key('Enter');
    await flush();
    expect([sends().length, send().disabled, FakeDictation.last!.aborted]).toEqual([1, true, false]);
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect([box.value, send().disabled, drafts()]).toEqual(['second\n\n> a line and this', false, { 1: 'second\n\n> a line and this' }]);
    key('Enter');
    await flush();
    expect(sends()[1]).toMatchObject({ text: 'second\n\n> a line and this', dictated: true });
  });

  it.each([[409, 'The session ended.', 'The session ended.'], [503, 'Gone.', 'The server did not answer, so your message may have gone. Gone.']])('puts a message answered %i back above what was typed since, with why', async (status, error, said) => {
    const page = start();

    page.typeIn('first');
    page.key('Enter');
    page.typeIn('second');
    page.pending.shift()!.fail(status, error);
    await flush();
    expect([page.box.value, page.error(), drafts()]).toEqual(['first\n\nsecond', said, { 1: 'first\n\nsecond' }]);
  });

  it('tells a new text from the one sent, though they are equal', async () => {
    const { box, typeIn, key, pending, page } = start();

    typeIn('again');
    key('Enter');
    typeIn('again');
    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 }, session: session({ id: 's2' }) });
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    page.show({ scope: { ...scope, scopeGen: 5 }, session: session() });
    expect(box.value).toBe('again');
  });

  it('shows an empty box on coming back before the answer, and gives the message back wherever the page is', async () => {
    const { box, typeIn, key, pending, page, composer } = start();
    const leave = () => page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 }, session: session({ id: 's2' }) });
    const back = () => page.show({ scope: { ...scope, scopeGen: 5 }, session: session() });

    typeIn('first');
    key('Enter');
    leave();
    back();
    expect(box.value).toBe('');
    leave();
    // A message given back meanwhile joins the reply, not the message on its way.
    composer.giveBack('1', 'spoken', 'Why.', true);
    pending.shift()!.fail(409, 'The session ended.');
    await flush();
    back();
    expect(box.value).toBe('first\n\nspoken');
  });

  it('keeps the message for a reload though New session opens, until something new takes its place', async () => {
    FakeDictation.on = true;

    const first = start();

    first.mic()!.click();
    FakeDictation.last!.hear(['spoken', true]);
    first.key('Enter');
    first.composer.newSession();
    first.close();

    const second = start();

    // The draft open at the reload shows again; leaving it brings the reply back.
    second.choose();
    expect(second.box.value).toBe('spoken');
    second.key('Enter');
    await flush();
    expect(second.sends().at(-1)).toMatchObject({ text: 'spoken', dictated: true });
    second.typeIn('typed');
    second.close();

    const third = start();

    expect(third.box.value).toBe('typed');
    third.key('Enter');
    await flush();
    expect(third.sends().at(-1)).not.toHaveProperty('dictated');
  });

  it('sends files with their message, leaves the limit to the next one, and brings them back when it is not sent', async () => {
    const { fetch, waiting } = heldFetch();
    const first = start({}, { fetch });
    const attach = async (page: typeof first, names: string[]) => {
      const event = new Event('drop', { bubbles: true, cancelable: true });

      Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: names.map((name) => new File(['d'], name)) } });
      document.body.dispatchEvent(event);
      for (const [index, one] of waiting.splice(0).entries()) one.answer(200, { path: `/up/${names[index]}`, image: false });
      await flush();
    };
    const names = (page: typeof first) => [...page.host.querySelectorAll('.attachment-name')].map((one) => one.textContent);

    await attach(first, ['a.txt']);
    first.typeIn('first');
    first.key('Enter');
    await flush();
    expect([names(first), drafts()]).toEqual([[], { 1: 'first @/up/a.txt' }]);
    const next = Array.from({ length: 9 }, (_, index) => `n${index}.txt`);

    await attach(first, next);
    expect(names(first)).toEqual(next);
    // The new files alone replace the message kept for a reload.
    expect(drafts()).toEqual({});
    first.pending.shift()!.fail(409, 'The session ended.');
    await flush();
    expect([first.box.value, names(first), first.error()]).toEqual(['first', ['a.txt', ...next], 'The session ended.']);
  });

  it('takes files out of the box with a message that waits for its last dictated words, and brings them back when those do not come', async () => {
    FakeDictation.on = true;
    FakeDictation.trails = true;
    onTestFinished(() => void (FakeDictation.trails = false));
    const { fetch, waiting } = heldFetch();
    const { host, box, mic, send, sends, error, composer, close } = start({}, { fetch });
    const names = () => [...host.querySelectorAll('.attachment-name')].map((one) => one.textContent);
    const event = new Event('drop', { bubbles: true, cancelable: true });

    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [new File(['d'], 'a.txt')] } });
    document.body.dispatchEvent(event);
    waiting.shift()!.answer(200, { path: '/up/a.txt', image: false });
    await flush();
    mic()!.click();
    FakeDictation.last!.hear(['look', false]);
    act(() => send().click());
    expect([names(), box.value, composer.pending().map((one) => one.text), drafts()]).toEqual([[], '', ['look @/up/a.txt'], { 1: 'look @/up/a.txt' }]);
    FakeDictation.last!.hear(['look here', true]);
    expect([composer.pending().map((one) => one.text), drafts()]).toEqual([['look here @/up/a.txt'], { 1: 'look here @/up/a.txt' }]);
    FakeDictation.last!.fail('network');
    await flush();
    expect([sends(), names(), box.value, error(), composer.pending()]).toEqual([[], ['a.txt'], 'look here', 'Dictation stopped: the speech service was lost.', []]);
    close();
  });

  it('keeps an open completion list across the answer, and sends a refused command as a command again', async () => {
    const { typeIn, key, pending, sends, menu } = start({}, { hold: /^(send|commands)$/ });
    const answer = async (route: string, value: unknown) => {
      pending.splice(pending.findIndex((one) => one.route === route), 1)[0]!.answer(value);
      await flush();
    };
    const commands = { commands: [{ name: 'compact', description: '' }] };

    typeIn('/com');
    await answer('commands', commands);
    key('Enter');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact ', command: true });
    pending.shift()!.fail(409, 'Busy.');
    await flush();
    key('Enter');
    await flush();
    expect(sends()).toHaveLength(2);
    expect(sends().at(-1)).toMatchObject({ command: true });
    typeIn('/co');
    await answer('send', sendAnswer('m2'));
    await answer('commands', commands);
    expect(menu().hidden).toBe(false);
  });

  it('keeps a change with no answer to send again as itself, unless something new was written, which takes the message above it', async () => {
    const alone = await withChoice();

    alone.typeIn('Push it.');
    alone.key('Enter');
    alone.pending.shift()!.fail(503, 'Gone.');
    await flush();
    expect([alone.box.value, alone.send().dataset['tip']]).toEqual(['Push it.', 'Send again']);
    alone.key('Enter');
    await flush();
    expect(alone.sends()[1]).toEqual(alone.sends()[0]);
    expect(alone.box.value).toBe('');
    alone.close();
    localStorage.clear();

    const written = await withChoice();

    written.typeIn('Push it.');
    written.key('Enter');
    written.typeIn('Then this.');
    written.pending.shift()!.fail(503, 'Gone.');
    await flush();
    expect([written.box.value, written.error()]).toEqual(['Push it.\n\nThen this.', 'The server did not answer, so your message may have gone. Gone.']);
    written.key('Enter');
    await flush();
    expect(written.sends()[1]).toMatchObject({ text: 'Push it.\n\nThen this.', choice: { permissionMode: 'acceptEdits' } });
    expect(written.sends()[1]!['opId']).not.toBe(written.sends()[0]!['opId']);
  });

  it('sends dictated words alone only while nothing else is on its way, and Send waits for them', async () => {
    const { box, typeIn, key, sends, pending, composer, error, send } = start();

    typeIn('typed');
    key('Enter');
    await composer.sendWords('1', 's', 'spoken');
    expect([sends().length, box.value, error()]).toEqual([1, 'spoken', HOLD_WAITS]);
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    void composer.sendWords('1', 's', 'alone');
    await flush();
    expect([sends().length, send().disabled, box.value]).toEqual([2, true, 'spoken']);
    pending.shift()!.answer(sendAnswer('m2'));
    await flush();
    expect([send().disabled, box.value]).toEqual([false, 'spoken']);
  });

  it.each([['taken', null], ['refused', 'The session ended.']])('says Sending… in the empty box from 1 second until a message is %s, only in its own work item', async (_name, refusal) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());

    const { box, typeIn, key, pending, page } = start();
    const settle = async () => {
      for (let i = 0; i < 5; i++) await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
    };

    typeIn('first');
    act(() => void key('Enter'));
    act(() => void vi.advanceTimersByTime(WORKING_MS - 1));
    expect(box.placeholder).toBe('Message…');
    act(() => void vi.advanceTimersByTime(1));
    expect(box.placeholder).toBe('Sending…');
    act(() => page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 }, session: session({ id: 's2' }) }));
    act(() => void vi.advanceTimersByTime(WORKING_MS));
    expect(box.placeholder).toBe('Message…');
    // Back in its work item, it says so at once.
    act(() => page.show({ scope: { ...scope, scopeGen: 5 }, session: session() }));
    expect(box.placeholder).toBe('Sending…');
    if (refusal === null) pending.shift()!.answer(sendAnswer('m1'));
    else pending.shift()!.fail(409, refusal);
    await settle();
    // A message the server took may wait in its queue: it is no longer sending.
    expect(box.placeholder).toBe('Message…');
  });

  it('stays Send until the message is through, then turns into Stop', async () => {
    const { typeIn, key, pending, send } = start({ session: session({ state: 'running' }) });

    typeIn('first');
    key('Enter');
    expect([send().classList.contains('stop'), send().disabled]).toEqual([false, true]);
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    expect([send().classList.contains('stop'), send().disabled]).toEqual([true, false]);
  });
});

describe('the composer list', () => {
  const commands = { value: { commands: [{ name: 'compact', description: 'Compact it' }, { name: 'clear', description: '' }] } };

  it('lists files after @ and commands after /, inserts the choice, and leaves Up and Down to the box when the list is closed', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ files: [{ path: 'src/my file.ts', dir: false }] }), { status: 200 }));
    const answers = { commands: { value: { commands: [{ name: 'review', description: 'Review it' }, { name: 'clear', description: '' }] } } };
    const { box: input, menu, sends, close } = start({ items: [message('m1', 1)] }, { fetch: fetch as unknown as typeof globalThis.fetch, hold: null, answers });

    input.value = 'see @my';
    input.setSelectionRange(7, 7);
    input.dispatchEvent(new Event('input'));
    await flush();
    expect((fetch.mock.calls as unknown as Array<[string]>).some(([url]) => url === '/v1/conversation/files?pageKey=pk&q=my')).toBe(true);
    expect(menu().textContent).toContain('src/my file.ts');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(input.value).toBe('see @"src/my file.ts" ');

    input.value = '/re';
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event('input'));
    await flush();
    expect(menu().textContent).toContain('/review');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(input.value).toBe('/review ');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(sends()[0]).toMatchObject({ text: '/review ', command: true });

    input.value = '';
    input.setSelectionRange(0, 0);
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }))).toBe(true);
    expect(input.value).toBe('');
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }))).toBe(true);
    expect(input.value).toBe('');

    input.value = 'draft';
    input.setSelectionRange(5, 5);
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }))).toBe(true);
    expect(input.value).toBe('draft');
    expect(input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', cancelable: true }))).toBe(true);
    expect(input.value).toBe('draft');
    close();
  });

  it('closes only the list on an Escape in the box, marking that Escape used, and leaves a later Escape to the page', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ files: [{ path: 'src/a.ts', dir: false }] }), { status: 200 }));
    const { typeIn, key, menu, close } = start({}, { fetch: fetch as unknown as typeof globalThis.fetch });

    typeIn('@a');
    await flush();
    expect(menu().hidden).toBe(false);
    // The first Escape closes the list alone, and the page's own Escape does not run.
    expect(key('Escape')).toBe(false);
    expect(menu().hidden).toBe(true);
    // With nothing left in the composer, Escape is the page's.
    expect(key('Escape')).toBe(true);
    close();
  });

  it("draws each file the @ list offers with its file type icon, and a folder with the folder icon", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ files: [{ path: 'src/a.ts', dir: false }, { path: 'data', dir: true }] }), { status: 200 }));
    const icons = { source: 'test', file: 0, fileNames: {}, fileExtensions: { ts: 1 }, languageIds: {}, languages: { names: {}, extensions: {}, patterns: [] }, icons: [['\ue000', '#ffffff', '#000000'], ['\ue001', '#ffffff', '#000000']] };

    registerFileIconLoader({ fetch: (async () => new Response(JSON.stringify(icons), { status: 200 })) as unknown as typeof globalThis.fetch, loaded: () => {} });
    onTestFinished(resetFileIcons);

    const { typeIn, menu, close } = start({}, { fetch: fetch as unknown as typeof globalThis.fetch });

    // The icon waits for the mapping from an effect, which Preact runs on a 35 ms timer in jsdom, later than a flush on a fast machine; act runs it.
    await act(async () => {
      typeIn('@a');
      await flush();
    });
    await flush();
    expect([...menu().querySelectorAll('.menu-item > span:first-child')].map((icon) => icon.className)).toEqual(['file-icon seti-1', 'codicon codicon-folder']);
    close();
  });

  it('sends a /name typed again by hand escaped, and the chosen one as a command while the text starts with it', async () => {
    const { box: input, typeIn, key, sends, pending, close } = start({}, { hold: /commands/ });
    const choose = async () => {
      typeIn('/co');
      pending.shift()!.answer(commands.value);
      await flush();
      key('Tab');
      expect(input.value).toBe('/compact ');
    };

    // Chosen from the list: goes as a command.
    await choose();
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact ', command: true });

    // Chosen, emptied and typed again by hand: a message.
    await choose();
    typeIn('');
    typeIn('/compact');
    pending.shift()!.answer({ commands: [] });
    await flush();
    key('Escape');
    key('Enter');
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '/compact' });
    expect(sends().at(-1)).not.toHaveProperty('command');
    expect(sends()).toHaveLength(2);
    close();
  });

  it("drops the composer list's answer that comes after Escape, dictated words or another selection, and closes an open list on a selection", async () => {
    FakeDictation.on = true;

    const { fetch, waiting } = heldFetch();
    const { box, typeIn, key, menu, mic, pending, send, choose, composer, page, close } = start({}, { fetch, hold: /commands/ });
    const files = { files: [{ path: 'src/a.ts', dir: false }] };

    typeIn('/co');
    key('Escape');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // A window blur also drops an answer still on its way.
    typeIn('/co');
    window.dispatchEvent(new Event('blur'));
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // Dictated words change the text the answer was for.
    typeIn('/co');
    mic()!.click();
    FakeDictation.last!.hear(['now', true]);
    expect(box.value).toBe('/co now');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // A list already open closes on dictated words, so Enter sends the text rather than picking for the text before it.
    typeIn('/co');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(false);
    mic()!.click();
    FakeDictation.last!.hear(['more', true]);
    expect(menu().hidden).toBe(true);
    expect(box.value).toBe('/co more');
    mic()!.click();

    // Another work item chosen before its scope comes.
    typeIn('see @sr');
    choose();
    waiting.shift()!.answer(200, files);
    await flush();
    expect(menu().hidden).toBe(true);

    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });

    // Sending closes a list open for the text sent, and drops one still on its way.
    typeIn('/co');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(false);
    send().click();
    expect(menu().hidden).toBe(true);
    await flush();
    typeIn('/co');
    send().click();
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(true);

    // A list already open closes at once.
    page.show({ scope: { ...scope, scopeGen: 5 } });
    typeIn('see @sr');
    waiting.shift()!.answer(200, files);
    await flush();
    expect(menu().hidden).toBe(false);
    choose();
    expect(menu().hidden).toBe(true);
    close();
  });

  it('picks from the composer list only on a bare Enter or Tab, and leaves keys an input method composes with to it', async () => {
    const { box: input, typeIn, key, menu, sends, pending, close } = start({}, { hold: /commands/ });

    typeIn('/co');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu().hidden).toBe(false);

    // Shift+Enter and Shift+Tab keep their own meaning, a new line and the focus moving back.
    expect(key('Enter', { shiftKey: true })).toBe(true);
    expect(key('Tab', { shiftKey: true })).toBe(true);
    // Ctrl, Alt or Meta with Enter or Tab do nothing.
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey']) {
      expect(key('Enter', { [modifier]: true })).toBe(false);
      expect(key('Tab', { [modifier]: true })).toBe(false);
    }

    // An input method's Enter, marked as composing or only by key code 229, is its own, with the list open or not.
    key('Enter', { isComposing: true });
    key('Enter', { keyCode: 229 });
    expect(input.value).toBe('/co');
    expect(menu().hidden).toBe(false);
    key('Escape');
    key('Enter', { isComposing: true });
    key('Enter', { keyCode: 229 });
    await flush();
    expect(input.value).toBe('/co');
    expect(sends()).toEqual([]);
    close();
  });

  it("names the composer list and its active option for screen readers, as the box's list", async () => {
    const { box: input, typeIn, key, menu: list, pending, close } = start({}, { hold: /commands/ });
    const menu = list();
    const selected = () => [...menu.querySelectorAll('[role="option"]')].map((option) => option.getAttribute('aria-selected'));

    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-controls')).toBe(menu.id);
    expect(menu.getAttribute('role')).toBe('listbox');
    typeIn('/c');
    pending.shift()!.answer(commands.value);
    await flush();
    expect(menu.getAttribute('aria-label')).toBe('Slash commands');
    expect(selected()).toEqual(['true', 'false']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/compact');
    key('ArrowDown');
    expect(selected()).toEqual(['false', 'true']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/clear');
    key('ArrowUp');
    expect(selected()).toEqual(['true', 'false']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)!.textContent).toContain('/compact');
    key('Escape');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);

    // Nothing found is an option that cannot be chosen, and no option is active.
    typeIn('/z');
    pending.shift()!.answer({ commands: [] });
    await flush();
    expect(menu.querySelector('[role="option"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    close();
  });
});

/** The work item's start draft, which New session in this work item… reads for what its session inherits: an ad-hoc work item's own choice. */
const INHERITS = { 'start-draft': { value: { playbook: null, playbooks: [], own: { harness: 'claude' }, prompt: null } } };

describe('New session in this work item…', () => {
  // The route the page asks for the harnesses, by the name the fake server answers it under.
  const LIST = HARNESS_LIST.path.slice(HARNESS_LIST.path.lastIndexOf('/') + 1);
  const harnesses = (defaultHarness: string) => ({ value: { defaultHarness, harnesses: HARNESSES, models: { claude: '', codex: '' }, modelChoices: { claude: [], codex: [] }, modes: { claude: null, codex: null } } });

  it('opens New session in this work item… as an empty draft in the shown work item, starting nothing until its first message is sent', async () => {
    const { box: input, type: typed, note, host, dialog, composer, calls, pending, error, send, pickSession, close } = start({ session: session({ harness: 'claude' }) }, { hold: /page-session/, answers: { ...INHERITS, [LIST]: harnesses('codex') } });
    const draftPosts = () => calls.filter((one) => one.route === 'page-session');
    const row = () => host.querySelector('.draft-choices');
    const drafting = (): boolean => composer.drafts.drafting(String(scope.workItemId), 'new-session');

    typed('The work item draft');
    composer.newSession();
    await flush();

    // An empty draft in the same work item, its composer focused, its harness the shown conversation's; nothing is made. With nothing to warn
    // of, no note shows, and no row shows above the composer, the model chip being in the composer.
    expect(note.textContent).toBe('');
    expect(row()).toBeNull();
    expect(drafting()).toBe(true);
    expect(host.querySelector('.composer-controls [data-action="model-picker"]')).not.toBeNull();
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(draftPosts()).toEqual([]);

    // Choosing a session in the dropdown, the one shown too, leaves it with an empty box at once, starting nothing, with the work item's own draft back.
    pickSession();
    expect(dialog.textContent).toBe('');
    expect(drafting()).toBe(false);
    expect(input.value).toBe('The work item draft');
    expect(draftPosts()).toEqual([]);

    // Another selection leaves it too.
    composer.newSession();
    await flush();
    typed('Never sent');
    composer.leave();
    expect(drafting()).toBe(false);
    expect(draftPosts()).toEqual([]);

    // A refused send keeps the draft and its text, with why.
    composer.newSession();
    await flush();
    typed('Why did it fail?');
    send().click();
    await flush();
    // The shown session's harness, inherited.
    expect(draftPosts().at(-1)?.body).toMatchObject({ scopeGen: 3, harness: 'claude', text: 'Why did it fail?' });
    expect(draftPosts().at(-1)?.body).not.toHaveProperty('workItemId');
    pending.shift()!.fail(409, 'A session of this work item is in a turn.');
    await flush();
    expect(error()).toBe('A session of this work item is in a turn.');
    expect(drafting()).toBe(true);
    expect(row()).toBeNull();
    expect(input.value).toBe('Why did it fail?');

    // Sent again, as a new operation, since the server answers a refused opId with its refusal: the server starts the session with the
    // message and shows it; the draft goes and the work item's own draft comes back.
    const refused = draftPosts().at(-1)!.body['opId'];

    send().click();
    pending.shift()!.answer({ workItemId: 1, sessionId: 's2' });
    await flush();
    expect(draftPosts()).toHaveLength(2);
    expect(draftPosts().at(-1)!.body['opId']).not.toBe(refused);
    expect(composer.drafts.drafting(String(scope.workItemId))).toBe(false);
    expect(input.value).toBe('The work item draft');
    close();
  });

  it('asks before a session chosen discards a typed first message: Keep keeps the draft, Discard leaves it and makes the choice', async () => {
    const { type, box, dialog, composer, calls, pickSession, close } = start({ session: session({ harness: 'claude' }) }, { answers: { ...INHERITS, [LIST]: harnesses('claude') } });
    const drafting = (): boolean => composer.drafts.drafting(String(scope.workItemId), 'new-session');
    const go = vi.fn();

    type('The work item draft');
    composer.newSession();
    await flush();
    type('A first message');

    // The choice waits for the question; Keep keeps the draft and its message, and makes no choice.
    expect(composer.mayLeave(go)).toBe(false);
    expect(dialog.querySelector('[role="alertdialog"]')!.textContent).toContain("Discard the new session's first message?");
    // A question with no detail draws no empty body between its title and its buttons.
    expect(dialog.querySelector('.dialog-body')).toBeNull();
    dialog.querySelector<HTMLElement>('[data-action="leave-keep"]')!.click();
    expect(dialog.textContent).toBe('');
    expect(go).not.toHaveBeenCalled();
    expect(drafting()).toBe(true);
    expect(box.value).toBe('A first message');

    // Discard drops the draft, puts the work item's own draft back, and makes the choice, which goes on now that nothing is asked.
    pickSession();
    dialog.querySelector<HTMLElement>('[data-action="leave-discard"]')!.click();
    expect(dialog.textContent).toBe('');
    expect(drafting()).toBe(false);
    expect(box.value).toBe('The work item draft');
    expect(composer.mayLeave(go)).toBe(true);
    expect(calls.filter((one) => one.route === 'page-session')).toEqual([]);

    // A box of only spaces leaves at once.
    composer.newSession();
    await flush();
    type('   ');
    pickSession();
    expect(dialog.textContent).toBe('');
    expect(drafting()).toBe(false);
    close();
  });

  it('takes dictation into its first message, which Send posts', async () => {
    FakeDictation.on = true;

    const { box, mic, send, composer, calls, pending, close } = start({ session: session({ harness: 'claude' }) }, { hold: /page-session/, answers: { ...INHERITS, [LIST]: harnesses('claude') } });

    composer.newSession();
    await flush();
    mic()!.click();
    FakeDictation.last!.listen();
    FakeDictation.last!.hear(['fix the login', true]);
    expect(box.value).toBe('fix the login');

    send().click();
    await flush();
    expect(calls.filter((one) => one.route === 'page-session').at(-1)?.body).toMatchObject({ text: 'fix the login' });
    pending.shift()!.answer({ workItemId: 1, sessionId: 's2' });
    await flush();
    close();
  });

  it('posts nothing when its permission mode changed while Send waited for the last words', async () => {
    FakeDictation.on = true;
    FakeDictation.trails = true;
    onTestFinished(() => void (FakeDictation.trails = false));
    const offered = HARNESSES.map((one) => ({ ...one, permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } }));
    const { box, mic, send, composer, calls, error, close } = start({ session: session({ harness: 'claude' }) }, { hold: /page-session/, answers: { ...INHERITS, [LIST]: { value: { ...harnesses('claude').value, harnesses: offered } } } });

    composer.newSession();
    await flush();
    mic()!.click();
    FakeDictation.last!.hear(['fix the', false]);
    send().click();
    await flush();
    act(() => document.querySelector<HTMLElement>('[data-action="model-picker"]')!.click());
    await flush();
    act(() => document.querySelector<HTMLElement>('[data-action="permission-menu"]')!.click());
    await flush();
    act(() => document.querySelector<HTMLElement>('[data-action="permission-mode"][data-mode="bypassPermissions"]')!.click());
    await flush();
    FakeDictation.last!.hear(['fix the login', true]);
    FakeDictation.last!.end();
    await flush();
    expect([calls.filter((one) => one.route === 'page-session'), box.value, error()]).toEqual([[], 'fix the login', SEND_CHANGED]);
    close();
  });

  it("presets New session in this work item…'s harness to the session shown, an earlier one included, not to the work item's current one", async () => {
    const { type, send, calls, composer, close } = start({ session: session({ harness: 'codex' }) }, { hold: /page-session/, answers: { ...INHERITS, [LIST]: harnesses('claude') } });

    composer.newSession();
    await flush();
    type('Hello');
    send().click();
    await flush();
    expect(calls.filter((one) => one.route === 'page-session').at(-1)?.body).toMatchObject({ harness: 'codex', text: 'Hello' });
    close();
  });

  it("keeps another work item's draft shown when a draft's first message is taken after the page moved to that work item", async () => {
    keepKindDraft({ item: '2', kind: 'new-session' }, { text: 'The other first message', dictated: false, opId: 'kept', fields: { harness: 'codex', model: '', otherModel: '', mode: '' }, sent: false });
    keepOpenKind('2', 'new-session');

    const { type, key, box, composer, page, pending, close } = start({}, { hold: /page-session/, answers: { ...INHERITS, [LIST]: harnesses('codex') } });

    composer.newSession();
    await flush();
    type('First message');
    key('Enter');
    // The page shows work item 2 when the answer comes.
    page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    pending.shift()!.answer({ workItemId: 1, sessionId: 's2' });
    await flush();
    expect(composer.drafts.drafting('2')).toBe(true);
    expect(box.value).toBe('The other first message');
    close();
  });

  it("keeps New session in this work item…'s draft over a reload, with its text, until it is discarded", async () => {
    const answers = { ...INHERITS, [LIST]: harnesses('claude') };
    const first = start({}, { answers });

    first.composer.newSession();
    await flush();
    first.type('Start over');
    first.close();

    const second = start({}, { answers });

    await flush();
    expect(second.composer.drafts.drafting(String(scope.workItemId))).toBe(true);
    expect(second.box.value).toBe('Start over');
    second.pickSession();
    second.dialog.querySelector<HTMLElement>('[data-action="leave-discard"]')!.click();
    expect(second.composer.drafts.drafting(String(scope.workItemId))).toBe(false);
    second.close();

    // Discarded, it is gone after a reload too.
    const third = start({}, { answers });

    await flush();
    expect(third.composer.drafts.drafting(String(scope.workItemId))).toBe(false);
    expect(third.box.value).toBe('');
    third.close();
  });
});

describe('drafts of other kinds in the composer', () => {
  const LIST = HARNESS_LIST.path.slice(HARNESS_LIST.path.lastIndexOf('/') + 1);
  const answers = { ...INHERITS, [LIST]: { value: { defaultHarness: 'claude', harnesses: HARNESSES, models: { claude: '', codex: '' }, modelChoices: { claude: [], codex: [] }, modes: { claude: null, codex: null } } } };

  it('shows the kind it drafts, sends by Enter only with text, read-only until the answer, then takes the reply back', async () => {
    const { box, type, key, send, host, composer, calls, pending, close } = start({ session: session({ harness: 'claude' }) }, { hold: /page-session/, answers });
    const posts = () => calls.filter((one) => one.route === 'page-session');

    type('A reply in progress');
    composer.newSession();
    await flush();

    expect(host.querySelector('.composer')!.getAttribute('data-draft-kind')).toBe('new-session');
    expect(box.getAttribute('aria-label')).toBe('Message');
    expect(box.placeholder).toBe('First message of the new session…');
    expect(box.value).toBe('');
    expect(host.querySelector<HTMLButtonElement>('button.attach')!.disabled).toBe(false);

    // Enter on the empty box sends nothing: the first message is the new session's prompt.
    key('Enter');
    await flush();
    expect(posts()).toEqual([]);
    type('Run the tests');
    key('Enter');
    await flush();
    expect(posts()).toHaveLength(1);
    expect(box.readOnly).toBe(true);
    expect(host.classList.contains('sending')).toBe(true);
    expect(send().disabled).toBe(true);

    pending.shift()!.answer({ workItemId: 1, sessionId: 's2' });
    await flush();
    expect(host.querySelector('.composer')!.getAttribute('data-draft-kind')).toBe('reply');
    expect(box.value).toBe('A reply in progress');
    expect(box.readOnly).toBe(false);
    close();
  });

  it('keeps a reply refused while a draft shows for the reply, not the draft, and leaving the draft brings it back', async () => {
    const { box, type, key, pending, dialog, composer, pickSession, close } = start({ session: session({ harness: 'claude' }) }, { answers });

    type('first words');
    key('Enter');
    pending.shift()!.answer(sendAnswer('m1'));
    await flush();
    type('Still typing');
    composer.newSession();
    await flush();
    type('Run the tests first');

    composer.notSent(message('m1', 9, { workItemId: 1, delivery: 'not-sent', error: 'The session ended.', text: 'first words' }), 'The session ended.', false);
    expect(box.value).toBe('Run the tests first');

    pickSession();
    dialog.querySelector<HTMLElement>('[data-action="leave-discard"]')!.click();
    await flush();
    expect(box.value).toBe('Still typing\n\nfirst words');
    close();
  });

  it('gives a message of no work item back to the reply, not to the draft shown', async () => {
    const { box, type, composer, close } = start({ session: session({ harness: 'claude' }) }, { answers });

    type('A reply');
    composer.newSession();
    await flush();
    type('First message');
    composer.giveBack(null, 'Given back', 'The session ended.');
    expect(box.value).toBe('First message');
    close();
    expect(draftOf('1')).toBe('A reply\n\nGiven back');
  });
});

describe('attaching files from the composer', () => {
  const chipNames = (host: HTMLElement) => [...host.querySelectorAll('.attachment')].map((chip) => [chip.querySelector('.attachment-name')?.textContent, chip.querySelector(':scope > .codicon, :scope > img.attachment-preview')?.className]);
  const pick = (host: HTMLElement, files: File[]) => {
    const picker = host.querySelector<HTMLInputElement>('input.attach-input')!;

    Object.defineProperty(picker, 'files', { value: files, configurable: true });
    picker.dispatchEvent(new Event('change'));
  };
  /** A paste or drop event carrying files, as a browser builds one. */
  const carrying = (type: 'paste' | 'drop' | 'dragover', field: 'clipboardData' | 'dataTransfer', files: File[], types = ['Files']) => {
    const event = new Event(type, { bubbles: true, cancelable: true });

    Object.defineProperty(event, field, { value: { files, types, dropEffect: 'none' } });
    return event;
  };

  it('keeps a pasted file and explains when an older environment cannot attach it to a new session', async () => {
    const list = HARNESS_LIST.path.split('/').at(-1)!;
    const { host, box, composer, calls, error, send, close } = start({}, {
      answers: {
        ...INHERITS,
        [list]: { value: { defaultHarness: 'claude', harnesses: HARNESSES, models: {}, modelChoices: {}, modes: {} } },
      },
    });

    composer.newSession();
    await flush();
    box.dispatchEvent(carrying('paste', 'clipboardData', [new File(['picture'], 'image.png', { type: 'image/png' })]));
    await vi.waitFor(() => expect(send().disabled).toBe(false));
    send().click();

    await vi.waitFor(() => expect(error()).toBe('Update Volant Code on this environment to attach files to the first message.'));
    expect(host.querySelector('.attachment-name')?.textContent).toBe('image.png');
    expect(calls.filter((one) => one.route === 'page-session')).toEqual([]);
    close();
  });

  it('opens a menu whose Choose files… opens the file picker, sends picked files to the server as chips, and sends their paths as mentions after the text once all have arrived', async () => {
    const { fetch, waiting: uploads } = heldFetch();
    const { host: composer, box: input, send: button, sends, close } = start({}, { fetch, hold: null });
    const send = button();

    expect([...composer.querySelectorAll('.composer-controls > .attach-anchor > button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Attach files']);

    const opened = vi.spyOn(composer.querySelector<HTMLInputElement>('input.attach-input')!, 'click').mockImplementation(() => {});

    act(() => composer.querySelector<HTMLButtonElement>('button.attach')!.click());
    expect([...composer.querySelectorAll('.attach-anchor [role="menuitem"]')].map((row) => row.textContent)).toEqual(['Paste from clipboard', 'Choose files…']);
    expect(opened).not.toHaveBeenCalled();
    act(() => composer.querySelector<HTMLElement>('[data-action="attach-pick"]')!.click());
    expect(opened).toHaveBeenCalledTimes(1);
    expect(composer.querySelector('.attach-anchor [role="menu"]')).toBeNull();

    const notes = new File(['hello'], 'notes one.txt', { type: 'text/plain' });
    const picture = new File([new Uint8Array([0x89, 0x50])], 'shot.png', { type: 'image/png' });

    pick(composer, [notes, picture]);
    expect(uploads.map((call) => [call.url, call.body, call.type])).toEqual([
      ['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=notes%20one.txt', notes, 'text/plain'],
      ['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=shot.png', picture, 'image/png'],
    ]);
    expect(chipNames(composer)).toEqual([['notes one.txt', 'codicon codicon-loading codicon-modifier-spin'], ['shot.png', 'codicon codicon-loading codicon-modifier-spin']]);
    input.value = 'Look at these';
    input.dispatchEvent(new Event('input'));
    // Nothing goes while a file is still on its way.
    expect(send.disabled).toBe(true);

    uploads[0]!.answer(200, { path: 'C:\\Temp\\volant-pasted\\attached-1-notes_one.txt', image: false });
    uploads[1]!.answer(200, { path: 'C:\\Temp\\volant-pasted\\pasted-1.png', image: true });
    await flush();
    expect(chipNames(composer)).toEqual([['notes one.txt', 'codicon codicon-file'], ['shot.png', 'attachment-preview']]);
    expect(send.disabled).toBe(false);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(sends()[0]).toMatchObject({ scopeGen: 3, sessionId: 's', launch: 'L', text: 'Look at these @"C:/Temp/volant-pasted/attached-1-notes_one.txt" @"C:/Temp/volant-pasted/pasted-1.png"' });
    expect(chipNames(composer)).toEqual([]);
    expect(composer.querySelector<HTMLElement>('.attachments')!.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem('volant.attachments') ?? '{}')).toEqual({});

    // Files alone make a message.
    pick(composer, [notes]);
    uploads[2]!.answer(200, { path: 'C:\\Temp\\a.txt', image: false });
    await flush();
    expect(input.value).toBe('');
    expect(send.disabled).toBe(false);
    send.click();
    await flush();
    expect(sends().at(-1)).toMatchObject({ text: '@"C:/Temp/a.txt"' });
    close();
  });

  it('ends a hold unsent when a message of files alone comes back into its box', async () => {
    FakeDictation.on = true;

    const { fetch, waiting: uploads } = heldFetch();
    const { host, box, send, sends, pending, composer, close } = start({}, { fetch });

    pick(host, [new File(['notes'], 'notes.txt', { type: 'text/plain' })]);
    uploads[0]!.answer(200, { path: '/up/a.txt', image: false });
    await flush();
    send().click();
    expect(composer.micKey.down()).toBe(true);
    composer.micKey.held!();
    FakeDictation.last!.hear(['spoken', true]);
    pending.shift()!.fail(409, 'The session ended.');
    await flush();
    composer.micKey.up(true);
    await flush();
    expect([sends().length, box.value, chipNames(host).length]).toEqual([1, 'spoken', 1]);
    close();
  });

  it("removes a chip and ends its upload, refuses a file too large or empty without sending it, says the server's refusal, and keeps chips per work item over a reload", async () => {
    const { fetch, waiting: uploads } = heldFetch();
    const first = start({}, { fetch });
    const composer = first.host;
    const error = first.error;

    pick(composer, [new File(['a'], 'a.txt')]);
    expect(uploads[0]!.type).toBe('application/octet-stream');
    composer.querySelector<HTMLButtonElement>('.attachment-remove')!.click();
    expect(chipNames(composer)).toEqual([]);
    await flush();
    // The upload ended with its chip, so its late answer adds nothing.
    uploads[0]!.answer(200, { path: 'C:\\Temp\\a.txt', image: false });
    await flush();
    expect(chipNames(composer)).toEqual([]);
    expect(error()).toBeNull();

    const big = new File(['x'], 'big.bin');

    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
    pick(composer, [big, new File([], 'empty.txt')]);
    expect(error()).toBe('big.bin is larger than 10 MB. empty.txt is empty.');
    expect(uploads).toHaveLength(1);

    pick(composer, [new File(['no'], 'fake.png', { type: 'image/png' })]);
    uploads[1]!.answer(400, { error: 'fake.png is not a PNG, JPEG, GIF or WebP image.' });
    await flush();
    expect(chipNames(composer)).toEqual([]);
    expect(error()).toBe('fake.png is not a PNG, JPEG, GIF or WebP image.');

    pick(composer, Array.from({ length: 11 }, (_, index) => new File(['c'], `c${index}.txt`)));
    expect(uploads).toHaveLength(12);
    expect(error()).toBe('A message takes at most 10 files.');
    uploads.slice(2).forEach((upload, index) => upload.answer(200, { path: `C:\\Temp\\c${index}.txt`, image: false }));
    await flush();
    expect(chipNames(composer)).toHaveLength(10);
    first.close();

    // A reload shows the work item's chips again; another work item has none.
    const second = start({}, { fetch });

    expect(chipNames(second.host).map(([name]) => name)).toEqual(Array.from({ length: 10 }, (_, index) => `c${index}.txt`));
    second.page.show({ scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    expect(chipNames(second.host)).toEqual([]);
    second.close();
  });

  it("previews a picture kept over a reload from the file the server wrote, and a file's icon once that preview does not load", async () => {
    const { fetch, waiting: uploads } = heldFetch();
    const first = start({}, { fetch });

    pick(first.host, [new File([new Uint8Array([0x89, 0x50])], 'shot.png', { type: 'image/png' }), new File(['n'], 'notes.txt', { type: 'text/plain' })]);
    uploads[0]!.answer(200, { path: 'C:\\Temp\\volant-pasted\\pasted-1.png', image: true });
    uploads[1]!.answer(200, { path: 'C:\\Temp\\volant-pasted\\attached-1-notes.txt', image: false });
    await flush();
    first.close();

    // The page no longer has the picture's bytes: its preview is read from the server's local file route by the path the server wrote it to.
    const second = start({}, { fetch });
    const preview = second.host.querySelector<HTMLImageElement>('img.attachment-preview')!;

    expect(chipNames(second.host)).toEqual([['shot.png', 'attachment-preview'], ['notes.txt', 'codicon codicon-file']]);
    expect(preview.getAttribute('src')).toBe(`/v1/conversation/local-file-raw?pageKey=pk&path=${encodeURIComponent('C:\\Temp\\volant-pasted\\pasted-1.png')}`);
    expect([preview.alt, preview.dataset['action']]).toEqual(['shot.png', 'view-picture']);

    // A file the server deleted, or will not send, leaves the picture's file type icon.
    preview.dispatchEvent(new Event('error'));
    await flush();
    expect(chipNames(second.host)).toEqual([['shot.png', 'codicon codicon-file'], ['notes.txt', 'codicon codicon-file']]);
    second.close();
  });

  describe('Paste from clipboard', () => {
    const holding = (read: () => Promise<unknown>) => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read } });
      onTestFinished(() => void Reflect.deleteProperty(navigator, 'clipboard'));
    };
    const item = (...types: string[]) => ({ types, getType: async (type: string) => new Blob(['data'], { type }) });
    const press = async (host: HTMLElement) => {
      act(() => host.querySelector<HTMLButtonElement>('button.attach')!.click());
      act(() => host.querySelector<HTMLElement>('[data-action="attach-paste"]')!.click());
      await flush();
    };

    it('attaches the image, even beside text', async () => {
      const { fetch, waiting: uploads } = heldFetch();
      const { host, error } = start({}, { fetch });

      holding(async () => [item('text/html', 'image/png')]);
      await press(host);
      expect(uploads.map((call) => [call.url, call.type])).toEqual([['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=image.png', 'image/png']]);
      expect(error()).toBeNull();
    });

    it.each([
      ['holds only text', async () => [item('text/plain')], 'The clipboard holds no image.'],
      ['is refused', () => Promise.reject(new DOMException('denied', 'NotAllowedError')), 'Not pasted: NotAllowedError: denied'],
      ['changes before the image is read', async () => [{ types: ['image/png'], getType: () => Promise.reject(new DOMException('changed', 'InvalidStateError')) }], 'Not pasted: InvalidStateError: changed'],
    ])('says why when the clipboard %s', async (_case, read, said) => {
      const { fetch, waiting: uploads } = heldFetch();
      const { host, error } = start({}, { fetch });

      holding(read);
      await press(host);
      expect([error(), uploads]).toEqual([said, []]);
    });

    it.each([
      ['once the focus is back, when Allow in the prompt left the page without it', 'granted', false],
      ['at once, when the focus came back before the refusal was handled', 'granted', true],
    ])('reads again %s', async (_case, state, focused) => {
      const { fetch, waiting: uploads } = heldFetch();
      const { host, error } = start({}, { fetch });
      const read = vi.fn(async () => [item('image/png')]).mockRejectedValueOnce(new DOMException('Document is not focused.', 'NotAllowedError'));

      holding(read);
      Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state }) } });
      onTestFinished(() => void Reflect.deleteProperty(navigator, 'permissions'));
      const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(focused);
      onTestFinished(() => hasFocus.mockRestore());
      await press(host);

      if (!focused) {
        expect([error(), uploads]).toEqual([null, []]);
        window.dispatchEvent(new Event('focus'));
        await flush();
      }

      expect([error(), uploads.map((call) => call.type)]).toEqual([null, ['image/png']]);
    });

    it('does not read again once the focus stays away, when the clipboard may hold something else', async () => {
      const { fetch, waiting: uploads } = heldFetch();
      const { host, error } = start({}, { fetch });
      const read = vi.fn(async () => [item('image/png')]).mockRejectedValueOnce(new DOMException('Document is not focused.', 'NotAllowedError'));

      holding(read);
      Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } });
      onTestFinished(() => void Reflect.deleteProperty(navigator, 'permissions'));
      const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      onTestFinished(() => hasFocus.mockRestore());
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => void vi.useRealTimers());
      // `press` ends with a flush, which waits on the timers faked here.
      void press(host);
      await vi.advanceTimersByTimeAsync(60_000);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect([error(), uploads, read.mock.calls.length]).toEqual(['Not pasted: NotAllowedError: Document is not focused.', [], 1]);
    });

    it('does not ask again when the operator blocks the clipboard', async () => {
      const { fetch } = heldFetch();
      const { host, error } = start({}, { fetch });
      const read = vi.fn(() => Promise.reject(new DOMException('denied', 'NotAllowedError')));

      holding(read);
      Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'denied' }) } });
      onTestFinished(() => void Reflect.deleteProperty(navigator, 'permissions'));
      await press(host);
      expect([error(), read.mock.calls.length]).toEqual(['Not pasted: NotAllowedError: denied', 1]);
    });

    it('attaches nothing once another work item shows', async () => {
      const { fetch, waiting: uploads } = heldFetch();
      const { host, page, error } = start({}, { fetch });
      let give = (_items: unknown[]): void => {};

      holding(() => new Promise((resolve) => (give = resolve)));
      await press(host);
      page.show({ scope: { ...scope, workItemId: 2 } });
      give([item('image/png')]);
      await flush();
      expect([error(), uploads]).toEqual(['Not pasted: another message shows now.', []]);
    });
  });

  it('attaches files pasted without text and dropped from the computer, and none for a session the page cannot talk to', async () => {
    const { fetch, waiting: uploads } = heldFetch();
    const { host: composer, box: input, page, composer: feature, close } = start({}, { fetch });
    const file = new File(['p'], 'image.png', { type: 'image/png' });
    const pasted = carrying('paste', 'clipboardData', [file]);

    input.dispatchEvent(pasted);
    expect(pasted.defaultPrevented).toBe(true);
    expect(uploads).toHaveLength(1);

    // Text copied with a picture, as from a web page, pastes as text.
    const withText = carrying('paste', 'clipboardData', [file], ['text/plain', 'text/html', 'Files']);

    input.dispatchEvent(withText);
    expect(withText.defaultPrevented).toBe(false);
    expect(uploads).toHaveLength(1);

    const over = carrying('dragover', 'dataTransfer', []);

    document.body.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(composer.classList.contains('drop-target')).toBe(true);

    const dropped = carrying('drop', 'dataTransfer', [new File(['d'], 'report.pdf', { type: 'application/pdf' })]);

    document.body.dispatchEvent(dropped);
    expect(dropped.defaultPrevented).toBe(true);
    expect(composer.classList.contains('drop-target')).toBe(false);
    expect(uploads.map((call) => call.url)).toEqual(['/v1/conversation/upload?pageKey=pk&scopeGen=3&name=image.png', '/v1/conversation/upload?pageKey=pk&scopeGen=3&name=report.pdf']);

    // A session the page cannot talk to takes no file, and a drop still does not open the file in the tab.
    page.show({ session: session({ state: 'ended', conversation: 'none', reason: 'The session never started.' }) });
    expect(composer.querySelector<HTMLButtonElement>('button.attach')!.disabled).toBe(true);

    const refused = carrying('drop', 'dataTransfer', [file]);

    document.body.dispatchEvent(refused);
    expect(refused.defaultPrevented).toBe(true);
    expect(uploads).toHaveLength(2);
    // Text dragged within the page is no file drop.
    const text = carrying('drop', 'dataTransfer', [], ['text/plain']);

    document.body.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
    // A picture dragged from the page itself, as from an open document, is no file from the computer, wherever it is dropped.
    document.body.dispatchEvent(new Event('dragstart', { bubbles: true }));

    const own = carrying('drop', 'dataTransfer', [file]);

    document.body.dispatchEvent(own);
    expect(own.defaultPrevented).toBe(false);
    document.body.dispatchEvent(new Event('dragend', { bubbles: true }));
    expect(uploads).toHaveLength(2);
    close();
  });
});

describe('where a reply goes', () => {
  const place: PlaceView = { machine: { name: 'studio-laptop', icon: 'laptop' }, environment: 'studio-laptop', project: 'ACME Storefront', facts: { project: null, repository: null, folder: null, playbook: null } };

  it("draws the chip after the paper clip in a reply's composer, and none in a draft's", async () => {
    const { host, composer, close } = start({ session: session({ harness: 'claude' }) }, { hold: /page-session/, answers: INHERITS, place });
    const chip = () => host.querySelector<HTMLElement>('.composer-controls .place-chip');

    expect(chip()?.textContent).toBe('studio-laptop · ACME Storefront');
    expect(host.querySelector('.composer-controls .attach-input')!.compareDocumentPosition(chip()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector('textarea')!.placeholder).toBe('Message…');

    composer.newSession();
    await flush();

    expect(chip()).toBeNull();
    close();
  });

  it('draws no chip while the page names no place', () => {
    const { host, close } = start();

    expect(host.querySelector('.place-chip')).toBeNull();
    close();
  });
});
