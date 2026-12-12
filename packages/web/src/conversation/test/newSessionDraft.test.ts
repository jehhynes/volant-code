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
/** A work item's target of a kind, as the composer gives it. */
const itemTarget = (kind: string) => (kind === 'project-session' ? null : ({ item: '1', kind } as never));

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
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());
    const sent = drafts.send('First message', 'button');

    // While the first draft's send waits, Cancel does nothing; the page moves away and back, and the operator opens another draft and types in it.
    expect(drafts.cancel()).toBe(false);
    drafts.leave();
    open();
    drafts.keep('Second message');
    await vi.waitFor(() => expect(keptDraft(TARGET)).toMatchObject({ text: 'Second message', opId: 'op2', fields: { harness: 'claude' }, sent: false }));
    answer({ value: { workItemId: 1, sessionId: 's2' } });
    expect(await sent).toBe(false);

    expect(keptDraft(TARGET)).toMatchObject({ text: 'Second message', opId: 'op2', sent: false });
    expect(drafts.get()?.opId).toBe('op2');

    // The newer draft's own send drops it.
    const second = drafts.send('Second message', 'enter');

    answer({ value: { workItemId: 1, sessionId: 's3' } });
    expect(await second).toBe(true);
    expect(keptDraft(TARGET)).toBeUndefined();
    expect(drafts.get()).toBeNull();
    expect(choices.get()).toBeNull();
  });

  it("sends the Mode chosen with the first message, and none while the harness's setting stands", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { drafts, choices, open } = draftOver({
      callRoute: async () => ({ value: { ...ONE_HARNESS.value, modes: { claude: { default: 'terminal' } } } }),
      callRetrying: async (_route, body) => (bodies.push(body()), { value: { workItemId: 1, sessionId: 's2' } }),
    });

    open();
    await vi.waitFor(() => expect(choices.get()?.modes).toEqual({ claude: { default: 'terminal' } }));
    await drafts.send('Hello', 'button');
    expect(bodies[0]).not.toHaveProperty('mode');

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());
    drafts.keep('Hello');
    choices.mode('structured');
    // Kept over a reload with the draft.
    expect(keptDraft(TARGET)).toMatchObject({ fields: { mode: 'structured' }, text: 'Hello' });
    await drafts.send('Hello', 'button');
    expect(bodies[1]).toMatchObject({ harness: 'claude', mode: 'structured' });
  });

  it('sends nothing for an empty box, however asked', async () => {
    const send = vi.fn(async () => ({ value: { workItemId: 1, sessionId: 's2' } }));
    const { drafts, choices, open } = draftOver({ callRoute: async () => ONE_HARNESS, callRetrying: send });

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());

    for (const via of ['enter', 'button', 'hold'] as const) {
      expect(drafts.ready('  ', via)).toBe(false);
      expect(await drafts.send('  ', via)).toBe(false);
    }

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

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());
    drafts.keep('Why did it fail?');

    // Refused: editable again, with why.
    expect(await drafts.send('Why did it fail?', 'button')).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'editing', error: 'A session of this work item is in a turn.' });
    expect(page.current()?.text).toBe('A session of this work item is in a turn.');
    expect(keptDraft(TARGET)).toMatchObject({ text: 'Why did it fail?', sent: false });

    // No answer: read-only, kept as sent; its text and its choices stay as sent.
    expect(await drafts.send('Why did it fail?', 'enter')).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'unknown' });
    expect(drafts.frozen()).toBe(true);
    drafts.keep('Edited after');
    choices.mode('structured');
    expect(await drafts.send('Edited after', 'button')).toBe(false);
    expect(keptDraft(TARGET)).toMatchObject({ text: 'Why did it fail?', fields: { mode: '' }, sent: true });

    // Nothing is sent again by itself; Cancel drops it.
    expect(bodies.map((one) => [one['opId'], one['text'], one['harness']])).toEqual([
      ['op1', 'Why did it fail?', 'claude'],
      ['op1', 'Why did it fail?', 'claude'],
    ]);
    expect(drafts.cancel()).toBe(true);
    expect(keptDraft(TARGET)).toBeUndefined();
    expect(drafts.get()).toBeNull();
  });

  it('shows a draft with no answer read-only over a reload, its choices as sent, and its note offers Cancel alone', async () => {
    const send = vi.fn(async () => ({ failed: { status: 0, body: { error: 'The server did not answer.' }, failure: 'network' } }));
    const server = { callRoute: async () => ({ value: { ...ONE_HARNESS.value, harnesses: [...ONE_HARNESS.value.harnesses, { id: 'beta', label: 'Beta', icon: 'beta' }], models: { claude: '', beta: '' }, modelChoices: { claude: [], beta: [] }, modes: { claude: null, beta: null } } }), callRetrying: send };
    const { drafts, choices, open } = draftOver(server);

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());
    await drafts.send('Hello', 'button');

    const again = draftOver(server);
    const note = document.createElement('div');
    const cancel = vi.fn(() => again.drafts.cancel());

    expect(again.drafts.follow('1', itemTarget, () => '')).toBe('Hello');
    await vi.waitFor(() => expect(again.choices.get()?.installed).not.toBeNull());
    mount(note, again.drafts.spec()!.note(again.drafts.get()!, { cancel, focus: () => {} }));
    expect(note.textContent).toContain('The server did not answer, so the session may have started.');
    expect([...note.querySelectorAll<HTMLButtonElement>('.harness-option')].map((one) => one.disabled)).toEqual([true, true]);
    note.querySelector<HTMLButtonElement>('.session-resume')!.click();
    expect(cancel).toHaveBeenCalled();
    expect(keptDraft(TARGET)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('shows a draft read-only after a reload while its send is still on its way', async () => {
    const { drafts, choices, open } = draftOver({ callRoute: async () => ONE_HARNESS, callRetrying: () => new Promise(() => {}) });

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());
    void drafts.send('Hello', 'button');

    const again = draftOver({ callRoute: async () => ONE_HARNESS, callRetrying: () => new Promise(() => {}) });

    expect(again.drafts.follow('1', itemTarget, () => '')).toBe('Hello');
    expect(again.drafts.get()).toMatchObject({ opId: 'op1', phase: 'unknown' });
    expect(again.drafts.frozen()).toBe(true);
  });

  it("starts in the default when the shown session's harness is not offered and no harness is Ready, saying why and which harness it takes", async () => {
    const page = pageToast();
    const { choices, open } = harnessDraft('codex', 'claude', 'checking');

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());

    expect(choices.get()?.harness).toBe('claude');
    // The note, with the warning of the harness taken.
    expect(page.current()?.text).toBe('Codex is not installed. Using Claude instead. Claude is signed out. Sign in with claude auth login.');
  });

  it('starts in the first Ready harness when neither the shown nor the default harness is offered, naming the reason and the harness taken', async () => {
    const page = pageToast();
    const { choices, open } = harnessDraft('codex', 'codex');

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());

    expect(choices.get()?.harness).toBe('beta');
    expect(page.current()?.text).toBe('Codex is not installed. Using Beta instead.');
  });

  it('shows the warning of a signed-out harness the operator switches the draft to', async () => {
    const page = pageToast();
    const { choices, open } = harnessDraft('beta', 'beta');

    open();
    await vi.waitFor(() => expect(choices.get()?.installed).not.toBeNull());
    expect(page.current()).toBeNull();

    choices.harness('claude');
    expect(page.current()?.text).toBe('Claude is signed out. Sign in with claude auth login.');

    page.clear();
    choices.harness('beta');
    expect(page.current()).toBeNull();
  });
});
