import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandoffPreview } from '@volant/shared/routes/handoffRoutes';
import { Store } from '../../shell/store.js';
import { mount } from '../../shell/island.js';
import { continueDraft, PREVIEW_AFTER_MS } from '../continueDraft.js';
import { keptDraft } from '../drafts.js';
import { kindDrafts } from '../kindDrafts.js';

afterEach(() => localStorage.clear());

const TARGET = { item: '1', kind: 'continue' } as const;
const target = (model: string, fits: boolean, readTokens = 100) => ({ id: `codex ${model}`, harness: 'codex', harnessLabel: 'Codex', model, modelLabel: model.toUpperCase(), readTokens, fits, text: `${model} ${fits ? 'fits' : 'does not fit'}` });
const PREVIEW: HandoffPreview = { messages: 4, tokens: 100, targets: [target('gpt-9', true), target('gpt-8', false)], chosen: 'codex gpt-9' };

/** Continue's draft in work item 1, shown while `shown()` is 1, over a server whose preview and handoff the test answers. */
function draftOver(server: { callRoute: (route: { path: string }, input: Record<string, unknown>) => Promise<unknown>; callRetrying: (route: unknown, body: () => Record<string, unknown>) => Promise<unknown> }) {
  let opIds = 0;
  let shown = 1;
  const timers: Array<() => void> = [];
  const store = new Store();
  const drafts = kindDrafts(store, () => `op${++opIds}`, { connected: () => true });
  const draft = continueDraft(
    store,
    server as never,
    { scope: () => ({ workItemId: shown, scopeGen: 5 }) as never },
    { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => shown },
    drafts,
    String,
    { setTimeout: (run) => (timers.push(run), timers.length), clearTimeout: () => {} },
  );

  return { drafts, draft, timers, show: (id: number) => (shown = id), open: () => drafts.open(TARGET, () => '') };
}

/** The draft's note and chips as drawn. */
const drawn = (drafts: ReturnType<typeof kindDrafts>) => {
  const host = document.createElement('div');
  const controls = { cancel: () => {}, focus: () => {}, text: () => '', setText: () => {} };

  mount(host, [drafts.spec()!.note(drafts.get()!, controls), drafts.spec()!.chips(drafts.get()!, controls)] as never);
  return host;
};

describe('Continue in another harness…', () => {
  it("chooses the preview's first target that fits, with no note while it fits, offers the targets that do not fit disabled, and has Cancel", async () => {
    const asked: Array<Record<string, unknown>> = [];
    const { drafts, draft, open } = draftOver({ callRoute: async (_route, input) => (asked.push(input), { value: PREVIEW }), callRetrying: async () => ({ value: {} }) });

    open();
    await vi.waitFor(() => expect(draft.get().preview?.answer).not.toBeNull());
    expect(asked).toEqual([{ scopeGen: 5 }]);

    const host = drawn(drafts);

    expect(host.querySelector('.continue-note')).toBeNull();
    expect(host.querySelector('[data-action="continue-target"]')?.textContent).toContain('Codex · GPT-9');
    expect(drafts.ready('')).toBe(true);
    expect(drafts.spec()!.button(drafts.get()!)).toMatchObject({ label: 'Continue' });
    expect(drafts.spec()!.cancel(drafts.get()!, { cancel: () => {}, focus: () => {}, text: () => '', setText: () => {} })).toMatchObject({ disabled: false });
  });

  it('says why Continue cannot go in its note: a target that does not fit, or no preview yet', async () => {
    const { drafts, draft, open } = draftOver({ callRoute: async () => ({ value: { ...PREVIEW, targets: [target('gpt-8', false)], chosen: 'codex gpt-8' } }), callRetrying: async () => ({ value: {} }) });

    open();
    expect(drawn(drafts).querySelector('.continue-note')?.textContent).toBe('Reading the conversation…');
    await vi.waitFor(() => expect(draft.get().preview?.answer).not.toBeNull());
    expect(drawn(drafts).querySelector('.continue-note')?.textContent).toBe('gpt-8 does not fit');
    expect(drafts.ready('')).toBe(false);
  });

  it('asks the preview again with the note once typing stops, and waits for it before Continue can go', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const answers: Array<(value: unknown) => void> = [];
    const { drafts, draft, timers, open } = draftOver({ callRoute: (_route, input) => (asked.push(input), new Promise((resolve) => answers.push(resolve))), callRetrying: async () => ({ value: {} }) });

    open();
    answers.shift()!({ value: PREVIEW });
    await vi.waitFor(() => expect(draft.get().preview?.answer).not.toBeNull());

    drafts.keep('Mind the cache.');
    drafts.spec()!.typed!('Mind the cache.');
    // Not yet asked with the note: Continue waits.
    expect(drafts.ready('Mind the cache.')).toBe(false);
    timers.at(-1)!();
    expect(asked.at(-1)).toEqual({ scopeGen: 5, note: 'Mind the cache.' });

    // An answer for an earlier note is dropped.
    drafts.spec()!.typed!('Mind the cache, and the logs.');
    timers.at(-1)!();
    answers.shift()!({ value: { ...PREVIEW, targets: [target('gpt-9', false)] } });
    answers.shift()!({ value: { ...PREVIEW, targets: [target('gpt-9', true, 140)] } });
    await vi.waitFor(() => expect(draft.get().preview?.answer?.targets[0]?.readTokens).toBe(140));
    // The composer asks with the box's text and its live words joined, which can end in a space.
    expect(drafts.ready('Mind the cache, and the logs. ')).toBe(true);
    expect(PREVIEW_AFTER_MS).toBe(600);
  });

  it("sends the chosen target and the note under the draft's one opId, for the work item it was opened in only, and keeps the pick", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { drafts, draft, open, show } = draftOver({
      callRoute: async () => ({ value: { ...PREVIEW, targets: [target('gpt-9', true), target('gpt-7', true)] } }),
      callRetrying: async (_route, body) => (bodies.push(body()), show(2), bodies.push(body()), { failed: { status: 409, body: { error: 'Refused.' }, failure: 'refused' } }),
    });

    open();
    await vi.waitFor(() => expect(draft.get().preview?.answer).not.toBeNull());
    (drafts.spec()!.chips(drafts.get()!, { cancel: () => {}, focus: () => {}, text: () => '', setText: () => {} }) as unknown as { props: { onChoose(value: string): void } }).props.onChoose('codex gpt-7');
    expect(keptDraft(TARGET)?.fields).toEqual({ target: 'codex gpt-7' });

    expect(await drafts.send('')).toBe(false);
    // The first try for work item 1; a retry after the page moved to work item 2 names no scope it takes.
    expect(bodies).toEqual([
      { scopeGen: 5, opId: 'op1', harness: 'codex', model: 'gpt-7', note: null },
      { scopeGen: -1, opId: 'op1', harness: 'codex', model: 'gpt-7', note: null },
    ]);
    expect(drafts.get()).toMatchObject({ phase: 'editing', error: 'Refused.' });
  });
});
