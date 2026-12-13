import { afterEach, describe, expect, it, vi } from 'vitest';
import { keptDraft } from '../drafts.js';
import { Store } from '../../shell/store.js';
import { kindDrafts } from '../kindDrafts.js';
import { newSessionDraft } from '../newSessionDraft.js';
import { mount } from '../../shell/island.js';
import { toast } from '../../shell/toast.js';
import type { Toast } from '../../shell/toast.js';

const shown: Toast[] = [];

afterEach(() => {
  localStorage.clear();
  for (const one of shown.splice(0)) one.close();
});

/** The page's toast, which the draft's notes show in. */
function pageToast(): Toast {
  const one = toast(document.createElement('div'));

  shown.push(one);
  return one;
}

const TARGET = { item: '1', kind: 'new-session' } as const;
const ONE_HARNESS = { value: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: { claude: '' }, modelChoices: { claude: [] }, modes: { claude: null } } };

/**
 * New session in this work item… over `server`, in work item 1 whose shown session runs in `sessionHarness`: the composer's drafts and the
 * kind's own choices.
 */
function draftOver(server: { callRoute: () => Promise<unknown>; callRetrying: (route: unknown, body: () => Record<string, unknown>) => Promise<unknown> }, sessionHarness: string | null = null) {
  let opIds = 0;
  const store = new Store();
  const drafts = kindDrafts(store, () => `op${++opIds}`, { connected: () => true });
  const choices = newSessionDraft(
    store,
    server as never,
    { scope: () => ({ workItemId: 1, scopeGen: 1 }) as never, session: () => (sessionHarness === null ? null : ({ harness: sessionHarness } as never)) },
    { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1 },
    drafts,
  );

  return { drafts, choices, open: () => drafts.open(TARGET, () => '') };
}

/**
 * A draft whose shown session runs in `sessionHarness`, over a server that offers Claude, Signed out, and Beta, `betaStatus`, with
 * `defaultHarness` as its default and Codex not installed.
 */
function harnessDraft(sessionHarness: string, defaultHarness: string, betaStatus = 'ready') {
  return draftOver(
    {
      callRoute: async () => ({
        value: {
          defaultHarness,
          harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }, { id: 'beta', label: 'Beta', icon: 'beta' }],
          models: { claude: '', beta: '' },
          modelChoices: { claude: [], beta: [] },
          modes: { claude: null, beta: null },
          warnings: { claude: 'Claude is signed out. Sign in with claude auth login.' },
          unavailable: { codex: 'Codex is not installed.' },
          statuses: { claude: 'signed-out', beta: betaStatus },
        },
      }),
      callRetrying: async () => ({ value: { workItemId: 1, sessionId: 's2' } }),
    },
    sessionHarness,
  );
}

describe('New session in this work item…', () => {
  it('keeps a newer draft of the work item when an older send succeeds after it', async () => {
    let answer!: (value: unknown) => void;
    const { drafts, choices, open } = draftOver({ callRoute: async () => ONE_HARNESS, callRetrying: () => new Promise((resolve) => (answer = resolve)) });

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    const sent = drafts.send('First message');

    // While the first draft's send waits, Cancel does nothing; the page moves away and back, and the operator opens another draft and types in it.
    expect(drafts.cancel()).toBe(false);
    drafts.leave();
    open();
    drafts.keep('Second message');
    await vi.waitFor(() => expect(keptDraft(TARGET)).toMatchObject({ text: 'Second message', opId: 'op2', fields: { choice: {} }, sent: false }));
    answer({ value: { workItemId: 1, sessionId: 's2' } });
    expect(await sent).toBe(false);

    expect(keptDraft(TARGET)).toMatchObject({ text: 'Second message', opId: 'op2', sent: false });
    expect(drafts.get()?.opId).toBe('op2');

    // The newer draft's own send drops it.
    const second = drafts.send('Second message');

    answer({ value: { workItemId: 1, sessionId: 's3' } });
    expect(await second).toBe(true);
    expect(keptDraft(TARGET)).toBeUndefined();
    expect(drafts.get()).toBeNull();
    expect(choices.get()).toBeNull();
  });

  it("sends the mode Runs as chose with the first message, none while the harness's setting stands, and keeps it only for this start", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { drafts, choices, open } = draftOver({
      callRoute: async () => ({ value: { ...ONE_HARNESS.value, modes: { claude: { default: 'terminal' } } } }),
      callRetrying: async (_route, body) => (bodies.push(body()), { value: { workItemId: 1, sessionId: 's2' } }),
    });

    open();
    await vi.waitFor(() => expect(choices.get()?.listed?.modes).toEqual({ claude: { default: 'terminal' } }));
    await drafts.send('Hello');
    expect(bodies[0]).not.toHaveProperty('mode');

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    drafts.keep('Hello');
    choices.mode('structured');
    // Not kept over a reload: the device keeps the text and model choice only.
    expect(keptDraft(TARGET)?.fields).not.toHaveProperty('mode');
    await drafts.send('Hello');
    expect(bodies[1]).toMatchObject({ harness: 'claude', mode: 'structured' });
  });

  it('sends nothing for an empty box', async () => {
    const send = vi.fn(async () => ({ value: { workItemId: 1, sessionId: 's2' } }));
    const { drafts, choices, open } = draftOver({ callRoute: async () => ONE_HARNESS, callRetrying: send });

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());

    expect(drafts.ready('  ')).toBe(false);
    expect(await drafts.send('  ')).toBe(false);

    expect(send).not.toHaveBeenCalled();
  });

  it('keeps a refused draft editable with its text, and freezes one with no answer, which Cancel drops', async () => {
    const page = pageToast();
    const bodies: Array<Record<string, unknown>> = [];
    const answers: unknown[] = [
      { failed: { status: 409, body: { error: 'A session of this work item is in a turn.' }, failure: 'refused' } },
      { failed: { status: 0, body: { error: 'The server did not answer.' }, failure: 'network' } },
    ];
    const server = { callRoute: async () => ONE_HARNESS, callRetrying: async (_route: unknown, body: () => Record<string, unknown>) => (bodies.push(body()), answers.shift() ?? { value: { workItemId: 1, sessionId: 's2' } }) };
    const { drafts, choices, open } = draftOver(server);
    const controls = { cancel: () => {}, focus: () => {}, text: () => '', setText: () => {} };

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    drafts.keep('Why did it fail?');

    // Refused: editable again, with why.
    expect(await drafts.send('Why did it fail?')).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'editing', error: 'A session of this work item is in a turn.' });
    expect(page.current()?.text).toBe('A session of this work item is in a turn.');
    expect(keptDraft(TARGET)).toMatchObject({ text: 'Why did it fail?', sent: false });
    // An editable draft has no Cancel: choosing a session leaves it.
    expect(drafts.spec()!.cancel(drafts.get()!, controls)).toBeNull();

    // No answer: read-only, kept as sent; its text and its choices stay as sent.
    expect(await drafts.send('Why did it fail?')).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'unknown' });
    expect(drafts.frozen()).toBe(true);
    drafts.keep('Edited after');
    choices.mode('structured');
    expect(await drafts.send('Edited after')).toBe(false);
    expect(choices.get()?.mode).toBe('');
    expect(keptDraft(TARGET)).toMatchObject({ text: 'Why did it fail?', sent: true });
    expect(drafts.spec()!.cancel(drafts.get()!, controls)).toMatchObject({ disabled: false });

    // Nothing is sent again by itself; Cancel drops it.
    // A refused send's next is a new operation, since the server answers a repeated opId with its first answer.
    expect(bodies.map((one) => [one['opId'], one['text'], one['harness']])).toEqual([
      ['op1', 'Why did it fail?', 'claude'],
      ['op2', 'Why did it fail?', 'claude'],
    ]);
    expect(drafts.cancel()).toBe(true);
    expect(keptDraft(TARGET)).toBeUndefined();
    expect(drafts.get()).toBeNull();
  });

  it('shows a draft with no answer read-only over a reload, its choices as sent, saying so, with Cancel', async () => {
    const send = vi.fn(async () => ({ failed: { status: 0, body: { error: 'The server did not answer.' }, failure: 'network' } }));
    const server = { callRoute: async () => ({ value: { ...ONE_HARNESS.value, harnesses: [...ONE_HARNESS.value.harnesses, { id: 'beta', label: 'Beta', icon: 'beta' }], models: { claude: '', beta: '' }, modelChoices: { claude: [], beta: [] }, modes: { claude: null, beta: null } } }), callRetrying: send };
    const { drafts, choices, open } = draftOver(server);

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    await drafts.send('Hello');

    const again = draftOver(server);
    const note = document.createElement('div');
    const cancel = vi.fn(() => again.drafts.cancel());

    expect(again.drafts.follow('1', () => '')).toBe('Hello');
    await vi.waitFor(() => expect(again.choices.get()?.listed).not.toBeNull());
    const controls = { cancel, focus: () => {}, text: () => '', setText: () => {} };

    mount(note, again.drafts.spec()!.note(again.drafts.get()!, controls));
    expect(note.textContent).toContain('The server did not answer, so the session may have started.');
    const button = again.drafts.spec()!.cancel(again.drafts.get()!, controls)!;

    expect(button.disabled).toBe(false);
    button.press();
    expect(cancel).toHaveBeenCalled();
    expect(keptDraft(TARGET)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('shows a draft read-only after a reload while its send is still on its way', async () => {
    const { drafts, choices, open } = draftOver({ callRoute: async () => ONE_HARNESS, callRetrying: () => new Promise(() => {}) });

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    void drafts.send('Hello');

    const again = draftOver({ callRoute: async () => ONE_HARNESS, callRetrying: () => new Promise(() => {}) });

    expect(again.drafts.follow('1', () => '')).toBe('Hello');
    expect(again.drafts.get()).toMatchObject({ opId: 'op1', phase: 'unknown' });
    expect(again.drafts.frozen()).toBe(true);
  });

  /** The draft's note as drawn. */
  const noteOf = (draft: ReturnType<typeof draftOver>): string => {
    const note = document.createElement('div');

    mount(note, draft.drafts.spec()!.note(draft.drafts.get()!, { cancel: () => {}, focus: () => {}, text: () => '', setText: () => {} }));
    return note.textContent ?? '';
  };

  it("inherits the default when the shown session's harness is not offered and no harness is Ready, saying why and which harness it takes", async () => {
    const draft = harnessDraft('codex', 'claude', 'checking');

    draft.open();
    await vi.waitFor(() => expect(draft.choices.get()?.listed).not.toBeNull());
    expect(draft.choices.get()?.listed?.base).toBe('claude');
    // The note, with the warning of the harness taken.
    expect(noteOf(draft)).toContain('Codex is not installed. Using Claude instead. Claude is signed out. Sign in with claude auth login.');
  });

  it('inherits the first Ready harness when neither the shown nor the default harness is offered, naming the reason and the harness taken', async () => {
    const draft = harnessDraft('codex', 'codex');

    draft.open();
    await vi.waitFor(() => expect(draft.choices.get()?.listed).not.toBeNull());
    expect(draft.choices.get()?.listed?.base).toBe('beta');
    expect(noteOf(draft)).toContain('Codex is not installed. Using Beta instead.');
  });

  it('shows the warning of a signed-out harness chosen in the chip, and sends the chip\'s choice', async () => {
    const draft = harnessDraft('beta', 'beta');

    draft.open();
    await vi.waitFor(() => expect(draft.choices.get()?.listed).not.toBeNull());
    expect(noteOf(draft)).not.toContain('signed out');

    draft.choices.choose({ harness: 'claude', model: { follow: 'opus' }, effort: 'high' });
    expect(noteOf(draft)).toContain('Claude is signed out. Sign in with claude auth login.');
    expect(keptDraft(TARGET)?.fields).toMatchObject({ choice: { harness: 'claude', model: { follow: 'opus' }, effort: 'high' } });
  });

  it('sends the chosen harness, model as modelRef and effort', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = { callRoute: async () => ONE_HARNESS, callRetrying: async (_route: unknown, body: () => Record<string, unknown>) => (bodies.push(body()), { value: { workItemId: 1, sessionId: 's2' } }) };
    const { drafts, choices, open } = draftOver(server);

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    choices.choose({ harness: 'claude', model: { id: 'opus-9' }, effort: 'high' });
    await drafts.send('Hello');
    expect(bodies[0]).toMatchObject({ harness: 'claude', model: 'opus-9', modelRef: { id: 'opus-9' }, effort: 'high', text: 'Hello' });
  });

  it("offers Runs as in the chip for a harness whose modes switch, keeps it for a model in the same harness, and resets it for another", async () => {
    const { drafts, choices, open } = draftOver({ callRoute: async () => ({ value: { ...ONE_HARNESS.value, harnesses: [...ONE_HARNESS.value.harnesses, { id: 'beta', label: 'Beta', icon: 'beta' }], modes: { claude: { default: 'terminal' }, beta: null } } }), callRetrying: async () => ({ value: {} }) }, 'claude');
    const props = () => drafts.spec()!.model!(drafts.get()!)!;

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    expect(props().runsAs).toMatchObject({ mode: 'terminal' });
    props().runsAs!.set('structured');
    expect(props().runsAs).toMatchObject({ mode: 'structured' });
    props().onChange({ harness: 'claude', model: { id: 'opus-9' } });
    expect(choices.get()?.mode).toBe('structured');
    props().onChange({ harness: 'beta' });
    expect(choices.get()?.mode).toBe('');
    expect(props().runsAs).toBeUndefined();
  });
});
