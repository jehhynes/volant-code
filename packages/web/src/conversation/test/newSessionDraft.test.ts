import { afterEach, describe, expect, it, vi } from 'vitest';
import { keptDraft } from '../drafts.js';
import { Store } from '../../shell/store.js';
import { kindDrafts } from '../kindDrafts.js';
import { INHERITED_RETRY_MS, newSessionDraft } from '../newSessionDraft.js';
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
function draftOver(server: { callRoute: () => Promise<unknown>; callRetrying: (route: unknown, body: () => Record<string, unknown>) => Promise<unknown> }, sessionHarness: string | null = null, sessionMode: string | null = null) {
  let opIds = 0;
  const store = new Store();
  const drafts = kindDrafts(store, () => `op${++opIds}`, { connected: () => true });
  const choices = newSessionDraft(
    store,
    server as never,
    { scope: () => ({ workItemId: 1, scopeGen: 1 }) as never, session: () => (sessionHarness === null ? null : ({ harness: sessionHarness, ...(sessionMode === null ? {} : { permissionMode: { current: sessionMode } }) } as never)) },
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

  it("sends no mode with the first message: a new session runs in its harness's mode setting", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { drafts, choices, open } = draftOver({
      callRoute: async () => ({ value: { ...ONE_HARNESS.value, modes: { claude: { default: 'terminal' } } } }),
      callRetrying: async (_route, body) => (bodies.push(body()), { value: { workItemId: 1, sessionId: 's2' } }),
    });

    open();
    await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
    await drafts.send('Hello');
    expect(bodies[0]).not.toHaveProperty('mode');
  });

  it("starts in the shown session's mode, else its harness's in Settings, and always sends it", async () => {
    const listed = { value: { ...ONE_HARNESS.value, harnesses: [{ ...ONE_HARNESS.value.harnesses[0]!, permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } }] } };
    const sent = async (sessionMode: string | null): Promise<Record<string, unknown>> => {
      const bodies: Array<Record<string, unknown>> = [];
      const { drafts, choices, open } = draftOver({ callRoute: async () => listed, callRetrying: async (_route, body) => (bodies.push(body()), { value: { workItemId: 1, sessionId: 's2' } }) }, 'claude', sessionMode);

      open();
      await vi.waitFor(() => expect(choices.get()?.listed).not.toBeNull());
      await drafts.send('Hello');
      return bodies[0]!;
    };

    expect((await sent('bypassPermissions'))['permissionMode']).toBe('bypassPermissions');
    expect((await sent(null))['permissionMode']).toBe('auto');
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
      { failed: { status: 409, body: { error: 'The turn of a session of this work item is still running.' }, failure: 'refused' } },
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
    expect(drafts.get()).toMatchObject({ phase: 'editing', error: 'The turn of a session of this work item is still running.' });
    expect(page.current()?.text).toBe('The turn of a session of this work item is still running.');
    expect(keptDraft(TARGET)).toMatchObject({ text: 'Why did it fail?', sent: false });
    // An editable draft has no Cancel: choosing a session leaves it.
    expect(drafts.spec()!.cancel(drafts.get()!, controls)).toBeNull();

    // No answer: read-only, kept as sent; its text and its choices stay as sent.
    expect(await drafts.send('Why did it fail?')).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'unknown' });
    expect(drafts.frozen()).toBe(true);
    drafts.keep('Edited after');
    expect(await drafts.send('Edited after')).toBe(false);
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
    expect(note.textContent).toContain('No answer: the session may have started.');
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

  it("shows what the work item's next session inherits: its playbook's Run as in the playbook's harness, Settings' choice in any other, and sends only what is chosen", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const asked: string[] = [];
    const listed = {
      ...ONE_HARNESS.value,
      harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }, { id: 'beta', label: 'Beta', icon: 'beta' }],
      defaults: { claude: { harness: 'claude', model: { id: 'sonnet-9' }, effort: 'low' }, beta: { harness: 'beta', model: { id: 'b-1' } } },
    };
    const start = { playbook: 'fix', playbooks: [{ name: 'fix', runAs: { harness: 'claude', model: { id: 'opus-9' }, effort: 'high' } }], own: null, prompt: 'Fix it.' };
    const over = (harness: string) =>
      draftOver(
        {
          callRoute: (async (route: { path: string }) => (asked.push(route.path), { value: route.path.endsWith('/start-draft') ? start : listed })) as never,
          callRetrying: async (_route, body) => (bodies.push(body()), { value: { workItemId: 1, sessionId: 's2' } }),
        },
        harness,
      );
    const chipOf = (draft: ReturnType<typeof draftOver>) => draft.drafts.spec()!.model!(draft.drafts.get()!)!;
    const claude = over('claude');

    claude.open();
    await vi.waitFor(() => expect(chipOf(claude).base).toEqual({ harness: 'claude', model: { id: 'opus-9' }, effort: 'high' }));
    expect(chipOf(claude).bases).toEqual({ claude: { harness: 'claude', model: { id: 'opus-9' }, effort: 'high' }, beta: { harness: 'beta', model: { id: 'b-1' } } });
    expect(asked.some((path) => path.endsWith('/start-draft'))).toBe(true);
    await claude.drafts.send('Hello');
    expect(bodies[0]).toEqual(expect.not.objectContaining({ modelRef: expect.anything(), effort: expect.anything() }));

    // A session shown in another harness inherits that harness's choice in Settings, where the playbook's Run as does not apply.
    const beta = over('beta');

    beta.open();
    await vi.waitFor(() => expect(chipOf(beta).base).toEqual({ harness: 'beta', model: { id: 'b-1' } }));
  });

  it("waits for what the work item inherits before it sends, says why when that read fails, and shows Start's pending choice above the playbook's", async () => {
    const listed = { ...ONE_HARNESS.value, defaults: { claude: { harness: 'claude', model: { id: 'sonnet-9' } } } };
    const start = { playbook: 'fix', playbooks: [{ name: 'fix', runAs: { harness: 'claude', model: { id: 'opus-9' }, effort: 'high' } }], own: null, startChoice: { model: { id: 'haiku-9' } }, prompt: null };
    let answer!: (value: unknown) => void;
    const over = (read: () => Promise<unknown>) =>
      draftOver({ callRoute: (async (route: { path: string }) => (route.path.endsWith('/start-draft') ? read() : { value: listed })) as never, callRetrying: async () => ({ value: { workItemId: 1, sessionId: 's2' } }) }, 'claude');
    const ready = (draft: ReturnType<typeof draftOver>) => draft.drafts.spec()!.ready(draft.drafts.get()!, 'Hello', 0);
    const slow = over(() => new Promise((resolve) => (answer = resolve)));

    slow.open();
    await vi.waitFor(() => expect(slow.choices.get()?.listed).not.toBeNull());
    expect(ready(slow)).toBe(false);
    answer({ value: start });
    await vi.waitFor(() => expect(ready(slow)).toBe(true));
    // A failed Start's model choice still applies to the next task session, over the playbook's Run as.
    expect(slow.drafts.spec()!.model!(slow.drafts.get()!)!.base).toEqual({ harness: 'claude', model: { id: 'haiku-9' }, effort: 'high' });

    // A failed read says why and keeps Send off, then is asked again in place, so the draft keeps its text and choices.
    let reads = 0;
    const failing = over(async () => (++reads === 1 ? { failed: { status: 409, body: { error: 'The page shows another work item.' }, failure: 'refused' } } : { value: start }));

    failing.open();
    await vi.waitFor(() => expect(noteOf(failing)).toContain('The page shows another work item.'));
    expect(ready(failing)).toBe(false);
    await vi.waitFor(() => expect(ready(failing)).toBe(true), { timeout: INHERITED_RETRY_MS + 2_000 });
    expect(reads).toBe(2);
  });
});
