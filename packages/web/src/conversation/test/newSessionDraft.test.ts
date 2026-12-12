import { afterEach, describe, expect, it, vi } from 'vitest';
import { newDraftOf } from '../drafts.js';
import { Store } from '../../shell/store.js';
import { newSessionDraft } from '../newSessionDraft.js';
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

/**
 * A draft whose shown session runs in `sessionHarness`, over a server that offers Claude, Signed out, and Beta, `betaStatus`, with
 * `defaultHarness` as its default and Codex not installed.
 */
function harnessDraft(sessionHarness: string, defaultHarness: string, betaStatus = 'ready') {
  return newSessionDraft(
    new Store(),
    {
      callRoute: async () =>
        ({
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
        }) as never,
      callRetrying: (async () => ({ value: { workItemId: 1, sessionId: 's2' } })) as never,
      newOp: () => 'op1',
    },
    { scope: () => ({ workItemId: 1, scopeGen: 1 }) as never, session: () => ({ harness: sessionHarness }) as never },
    { connected: () => true },
    { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1 },
  );
}

describe('New session in this work item…', () => {
  it('keeps a newer draft of the work item when an older send succeeds after it', async () => {
    let text = 'First message';
    let opIds = 0;
    let answer!: (value: { value: { workItemId: number; sessionId: string } }) => void;
    const scope = { workItemId: 1, scopeGen: 1 };
    const drafts = newSessionDraft(
      new Store(),
      {
        callRoute: async () => ({ value: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: { claude: '' }, modelChoices: { claude: [] }, modes: { claude: null } } }) as never,
        callRetrying: () => new Promise((resolve) => (answer = resolve as typeof answer)) as never,
        newOp: () => `op${++opIds}`,
      },
      { scope: () => scope as never, session: () => null },
      { connected: () => true },
      { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1 },
    );

    drafts.start('1', () => text);
    const sent = drafts.send(text);

    // While the first draft's send waits, the operator opens another draft in the same work item and types in it.
    drafts.start('1', () => text);
    text = 'Second message';
    drafts.keep(text);
    // The harnesses' answer, which presets the newer draft's harness, arrives before the send's.
    await vi.waitFor(() => expect(newDraftOf('1')).toEqual({ harness: 'claude', model: '', otherModel: '', mode: '', text: 'Second message', opId: 'op2' }));
    answer({ value: { workItemId: 1, sessionId: 's2' } });
    await sent;

    expect(newDraftOf('1')).toEqual({ harness: 'claude', model: '', otherModel: '', mode: '', text: 'Second message', opId: 'op2' });

    // The newer draft's own send drops it.
    const second = drafts.send(text);

    answer({ value: { workItemId: 1, sessionId: 's3' } });
    await second;
    expect(newDraftOf('1')).toBeUndefined();
    expect(drafts.get()).toBeNull();
  });
  it("sends the Mode chosen with the first message, and none while the harness's setting stands", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const drafts = newSessionDraft(
      new Store(),
      {
        callRoute: async () => ({ value: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: { claude: '' }, modelChoices: { claude: [] }, modes: { claude: { default: 'terminal' } } } }) as never,
        callRetrying: (async (_route: unknown, body: () => Record<string, unknown>) => (bodies.push(body()), { value: { workItemId: 1, sessionId: 's2' } })) as never,
        newOp: () => 'op1',
      },
      { scope: () => ({ workItemId: 1, scopeGen: 1 }) as never, session: () => null },
      { connected: () => true },
      { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1 },
    );

    drafts.start('1', () => '');
    await vi.waitFor(() => expect(drafts.get()?.modes).toEqual({ claude: { default: 'terminal' } }));
    await drafts.send('Hello');
    expect(bodies[0]).not.toHaveProperty('mode');

    drafts.start('1', () => '');
    await vi.waitFor(() => expect(drafts.get()?.installed).not.toBeNull());
    drafts.mode('structured', 'Hello');
    // Kept over a reload with the draft.
    expect(newDraftOf('1')).toMatchObject({ mode: 'structured', text: 'Hello' });
    await drafts.send('Hello');
    expect(bodies[1]).toMatchObject({ harness: 'claude', mode: 'structured' });
  });

  it("starts in the default when the shown session's harness is not offered and no harness is Ready, saying why and which harness it takes", async () => {
    const page = pageToast();
    const drafts = harnessDraft('codex', 'claude', 'checking');

    drafts.start('1', () => '');
    await vi.waitFor(() => expect(drafts.get()?.installed).not.toBeNull());

    expect(drafts.get()?.harness).toBe('claude');
    // The note, with the warning of the harness taken.
    expect(page.current()?.text).toBe('Codex is not installed. Using Claude instead. Claude is signed out. Sign in with claude auth login.');
  });

  it('starts in the first Ready harness when neither the shown nor the default harness is offered, naming the reason and the harness taken', async () => {
    const page = pageToast();
    const drafts = harnessDraft('codex', 'codex');

    drafts.start('1', () => '');
    await vi.waitFor(() => expect(drafts.get()?.installed).not.toBeNull());

    expect(drafts.get()?.harness).toBe('beta');
    expect(page.current()?.text).toBe('Codex is not installed. Using Beta instead.');
  });

  it('shows the warning of a signed-out harness the operator switches the draft to', async () => {
    const page = pageToast();
    const drafts = harnessDraft('beta', 'beta');

    drafts.start('1', () => '');
    await vi.waitFor(() => expect(drafts.get()?.installed).not.toBeNull());
    expect(page.current()).toBeNull();

    drafts.harness('claude', 'Hello');
    expect(page.current()?.text).toBe('Claude is signed out. Sign in with claude auth login.');

    page.clear();
    drafts.harness('beta', 'Hello');
    expect(page.current()).toBeNull();
  });
});
