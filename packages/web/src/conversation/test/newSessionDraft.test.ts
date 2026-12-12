import { afterEach, describe, expect, it, vi } from 'vitest';
import { newDraftOf } from '../drafts.js';
import { Store } from '../../shell/store.js';
import { newSessionDraft } from '../newSessionDraft.js';

afterEach(() => {
  localStorage.clear();
});

describe('New session in this work item…', () => {
  it('keeps a newer draft of the work item when an older send succeeds after it', async () => {
    let text = 'First message';
    let opIds = 0;
    let answer!: (value: { value: { workItemId: number; sessionId: string } }) => void;
    const scope = { workItemId: 1, scopeGen: 1 };
    const drafts = newSessionDraft(
      new Store(),
      {
        callRoute: async () => ({ value: { defaultProvider: 'claude', providers: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: { claude: '' }, modelChoices: { claude: [] }, modes: { claude: null } } }) as never,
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
    // The providers' answer, which presets the newer draft's provider, arrives before the send's.
    await vi.waitFor(() => expect(newDraftOf('1')).toEqual({ provider: 'claude', model: '', otherModel: '', mode: '', text: 'Second message', opId: 'op2' }));
    answer({ value: { workItemId: 1, sessionId: 's2' } });
    await sent;

    expect(newDraftOf('1')).toEqual({ provider: 'claude', model: '', otherModel: '', mode: '', text: 'Second message', opId: 'op2' });

    // The newer draft's own send drops it.
    const second = drafts.send(text);

    answer({ value: { workItemId: 1, sessionId: 's3' } });
    await second;
    expect(newDraftOf('1')).toBeUndefined();
    expect(drafts.get()).toBeNull();
  });
  it("sends the Mode chosen with the first message, and none while the provider's setting stands", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const drafts = newSessionDraft(
      new Store(),
      {
        callRoute: async () => ({ value: { defaultProvider: 'claude', providers: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: { claude: '' }, modelChoices: { claude: [] }, modes: { claude: { default: 'terminal' } } } }) as never,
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
    expect(bodies[1]).toMatchObject({ provider: 'claude', mode: 'structured' });
  });
});
