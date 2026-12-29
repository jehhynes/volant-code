// The shown work item's subagents on the page: the dropdown's lists, a choice of one, and the read-only view kept up to date, through the
// slice's commands with a fake server, connection and document.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import { SUBAGENT_CONVERSATION, SUBAGENTS } from '@volant/shared/routes/subagentRoutes';
import type { SubagentAnswer, SubagentView } from '@volant/shared/routes/subagentRoutes';
import { Store } from '../../shell/store.js';
import { scope, session } from '../../test/pageFixtures.js';
import { sessionSlice } from '../sessionSlice.js';
import { IDLE_READ_MS, merged, RUNNING_READ_MS, subagents, subagentTimeline } from '../subagents.js';

const sub = (id: string, patch: Partial<SubagentView> = {}): SubagentView => ({ id, label: `${id} agent`, task: `do ${id}`, parent: null, startedAt: 1_000, state: 'running', ...patch });
const workItem = { ...scope.workItem, sessions: [{ sessionId: 's0', title: 'Earlier', state: 'ended' as const, startedAt: 0, harness: 'claude' }] };

type Answer = { value: unknown } | { failed: { status: number; body: Record<string, unknown> } };

function setup({ capable = true, own = false }: { capable?: boolean; own?: boolean } = {}) {
  const store = new Store();
  const shown = sessionSlice(store);
  const ends = new AbortController();
  const calls: Array<{ path: string; input: Record<string, unknown> }> = [];
  const answers: Array<(input: Record<string, unknown>) => Answer | Promise<Answer>> = [];
  const listAnswer = (input: Record<string, unknown>): Answer => ({ value: { subagents: input['of'] === 's' ? [sub('a1'), sub('a2', { parent: 'a1' })] : [] } });
  const server = {
    callRoute: vi.fn(async (route: { path: string }, input: Record<string, unknown>) => {
      calls.push({ path: route.path, input });
      return (route.path === SUBAGENTS.path ? listAnswer(input) : (answers.shift()?.(input) ?? { failed: { status: 409, body: { error: 'none' } } })) as never;
    }),
  };
  const document = { hidden: false, listeners: [] as Array<() => void>, addEventListener: (_type: string, listener: () => void) => void document.listeners.push(listener) };
  // The selection the page asks for, which `openSession` moves to the session asked for once the page may leave.
  let target: { workItemId: number; sessionId: string | null } | null = { workItemId: 1, sessionId: null };
  const selected = new Set<() => void>();
  const selection = { target: () => target, subscribe: (listener: () => void) => (selected.add(listener), () => void selected.delete(listener)) };
  const choose = (next: typeof target) => {
    target = next;
    selected.forEach((listener) => listener());
  };
  // Leaves at once, as with no draft, unless a test keeps the draft.
  let leaves = true;
  let asked: (() => void) | null = null;
  const openSession = vi.fn((workItemId: number, sessionId: string | null, chosen: () => void): void => {
    // The draft asks first, as `composer.mayLeave` does: Discard opens the session again with the same choice.
    if (!leaves) {
      asked = () => openSession(workItemId, sessionId, chosen);
      return;
    }

    chosen();
    choose({ workItemId, sessionId });
  });
  const mayLeave = vi.fn((go: () => void) => leaves || ((asked = go), false));
  const leave = vi.fn();
  let now = 10_000;
  const feature = subagents(
    { store, server, signal: ends.signal, now: () => now, openSession, mayLeave, leave, selection, document: document as unknown as Document },
    shown,
    { capabilities: () => (capable ? ['subagents'] : []), key: () => ({ environment: { address: 'here', own, local: true, id: null }, value: 'pk' }), environment: { address: 'here', own, local: true, id: null } },
  );
  const emit = (event: Record<string, unknown>) => shown.apply(event as unknown as PageEvent);
  const hello = (sessionId = 's', state: 'running' | 'ended' = 'running') =>
    emit({ type: 'hello', scope: { ...scope, workItem, sessionId, scopeGen: sessionId === 's' ? 3 : 4, ...(sessionId === 's' ? {} : { earlier: true }) }, sessions: [session({ id: sessionId, state, harness: 'claude' })], items: [], more: false, state: null });

  return {
    feature, server, calls, answers, document, openSession, mayLeave, leave, emit, hello, choose,
    /** The operator keeps the draft from now on; `discard` runs what waited for the draft to go. */
    keep: () => void (leaves = false),
    discard: () => {
      leaves = true;
      asked?.();
    },
    tick: (ms: number) => (now += ms),
    conversationCalls: () => calls.filter((one) => one.path === SUBAGENT_CONVERSATION.path),
    close: () => ends.abort(),
  };
}

/** An answer: from the start with reset unless `from` is given, as a continuing read sends its new entries. */
const read = (subagent: SubagentView, cursor: string, entries: SubagentAnswer['entries'] = [], from: number | null = null): Answer => ({ value: { subagent, cursor, from: from ?? 0, reset: from === null, entries } });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the dropdown’s lists', () => {
  it('reads each session of the shown work item, and nothing from an environment without subagents', async () => {
    const off = setup({ capable: false });

    off.hello();
    await off.feature.readLists();
    expect(off.calls).toEqual([]);

    // The page's own environment served this build, so it has them whatever its protocol says.
    const own = setup({ capable: false, own: true });

    own.hello();
    await own.feature.readLists();
    expect(own.calls.map((one) => one.input['of'])).toEqual(['s', 's0']);

    const on = setup();

    on.hello();
    await on.feature.readLists();
    expect(on.calls.map((one) => one.input)).toEqual([expect.objectContaining({ of: 's', workItemId: 1, scopeGen: 3 }), expect.objectContaining({ of: 's0' })]);
    expect(on.feature.get().lists.bySession.get('s')).toEqual({ state: 'ready', subagents: [sub('a1'), sub('a2', { parent: 'a1' })] });
  });
});

describe('a subagent shown', () => {
  it('shows one of the shown session at once, its task as a message from its parent, its tool calls in the chapters of its turn with their errors', async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => read(sub('a1'), 'r1', [{ role: 'user', text: 'Look' }, { role: 'tool', text: 'Bash: npm test', error: 'exit 1' }, { role: 'assistant', text: 'Done.' }]));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);

    const view = t.feature.conversation()!;

    expect(view.session).toMatchObject({ conversation: 'read-only', current: false, state: 'running', parent: { id: 's' } });
    expect(view.items.map((item) => [item.type, item.type === 'message' ? item.text : item.kind, item.type === 'reply' ? item.opening : null])).toEqual([
      ['message', '[from parent claude session s]\nLook', null],
      ['reply', 'aside', 'Done.'],
    ]);
    expect(view.chapters).toMatchObject([{ messageId: 'e0', finished: false, chapters: [{ marker: { kind: 'start' }, count: 1, calls: ['Bash: npm test · exit 1'] }, { marker: { kind: 'update', replyId: 'e2' }, count: 0 }] }]);
    expect(t.feature.conversation()).toBe(view);
    expect(t.openSession).not.toHaveBeenCalled();
  });

  it('says how many earlier entries the page was not sent, and numbers each entry by its place in the whole conversation', () => {
    const { items } = subagentTimeline([{ role: 'assistant', text: 'x' }], 3, { harness: 'codex', sessionId: 's', name: 'Plan' }, 'v', 5, false);

    expect(items[0]).toMatchObject({ kind: 'note', opening: '3 earlier entries not shown' });
    expect(items[1]).toMatchObject({ id: 'e3', ord: 3 });
  });

  it("takes a continuing answer's entries from its `from` on after what it had, and only the answer's after a reset", () => {
    const shown = { base: 10, entries: [{ role: 'tool' as const, text: 'a' }, { role: 'assistant' as const, text: 'b' }] };
    const answer = (from: number, reset: boolean) => ({ subagent: sub('a1'), cursor: 'i:13', from, reset, entries: [{ role: 'assistant' as const, text: 'b grown' }, { role: 'tool' as const, text: 'c' }] });

    expect(merged(shown, answer(11, false))).toMatchObject({ base: 10, cursor: 'i:13', entries: [{ text: 'a' }, { text: 'b grown' }, { text: 'c' }] });
    expect(merged(shown, answer(11, true))).toMatchObject({ base: 11, entries: [{ text: 'b grown' }, { text: 'c' }] });
    // An answer that starts before what the page has replaces it.
    expect(merged(shown, answer(4, false))).toMatchObject({ base: 4, entries: [{ text: 'b grown' }, { text: 'c' }] });
  });

  it("shows another session's subagent once that session's scope comes, and never after Keep, a refusal or another choice", async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => read(sub('b1'), 'r1', []));
    t.feature.choose('s0', 'b1');
    expect(t.openSession).toHaveBeenCalledWith(1, 's0', expect.any(Function));
    expect(t.feature.shown()).toBeNull();
    t.hello('s0', 'ended');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.feature.shown()?.key).toMatchObject({ sessionId: 's0', id: 'b1' });

    // Keep the draft: nothing is pending, and opening that session later shows the session, not the subagent.
    const kept = setup();

    kept.hello();
    kept.keep();
    kept.feature.choose('s0', 'b1');
    expect(kept.feature.get().pending).toBeNull();
    kept.hello('s0', 'ended');
    expect(kept.feature.shown()).toBeNull();

    // Discard after asking: the choice goes on.
    const discarded = setup();

    discarded.hello();
    discarded.keep();
    discarded.feature.choose('s0', 'b1');
    discarded.discard();
    expect(discarded.feature.get().pending).toMatchObject({ sessionId: 's0', id: 'b1' });

    // A refused selection moves the selection back: the choice is dropped, and a later scope of that session shows no subagent.
    const refused = setup();

    refused.hello();
    refused.feature.choose('s0', 'b1');
    refused.choose({ workItemId: 1, sessionId: null });
    expect(refused.feature.get().pending).toBeNull();
    refused.hello('s0', 'ended');
    expect(refused.feature.shown()).toBeNull();

    // Another navigation before the scope comes.
    const moved = setup();

    moved.hello();
    moved.feature.choose('s0', 'b1');
    moved.feature.navigated();
    moved.hello('s0', 'ended');
    expect(moved.feature.shown()).toBeNull();
  });

  it("asks before leaving a draft for a subagent of the shown session, and shows it only after Discard", async () => {
    const t = setup();

    t.hello();
    t.keep();
    t.answers.push(() => read(sub('a1'), 'r1', []));
    t.feature.choose('s', 'a1');
    expect(t.mayLeave).toHaveBeenCalled();
    expect(t.feature.shown()).toBeNull();
    t.discard();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.feature.shown()?.key.id).toBe('a1');
    expect(t.leave).toHaveBeenCalled();
  });

  it('leaves the shown draft for a subagent of the shown session when the draft needs no question, as an empty one', async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => read(sub('a1'), 'r1', []));
    t.feature.choose('s', 'a1');
    expect(t.leave).toHaveBeenCalledOnce();
    expect(t.feature.shown()?.key.id).toBe('a1');
  });

  it('goes once the page leaves for another work item, session or draft, the owning session itself too', async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => read(sub('a1'), 'r1', []));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);
    t.feature.navigated();
    expect(t.feature.shown()).toBeNull();
    // The same scope again shows the session, not the subagent.
    t.hello();
    expect(t.feature.shown()).toBeNull();
  });

  it('chooses the current session with null when the page shows an earlier one', () => {
    const t = setup();

    t.hello('s0', 'ended');
    t.feature.choose('s', 'a1');
    expect(t.openSession).toHaveBeenCalledWith(1, null, expect.any(Function));
  });

  it('drops an answer for a subagent no longer shown', async () => {
    const t = setup();
    let release: (answer: Answer) => void = () => {};

    t.hello();
    t.answers.push(() => new Promise<Answer>((done) => (release = done)));
    t.feature.choose('s', 'a1');
    t.answers.push(() => read(sub('a2'), 'r2', [{ role: 'assistant', text: 'second' }]));
    t.feature.choose('s', 'a2');
    await vi.advanceTimersByTimeAsync(0);
    release(read(sub('a1'), 'r1', [{ role: 'assistant', text: 'first' }]));
    await vi.advanceTimersByTimeAsync(0);

    expect(t.feature.shown()).toMatchObject({ key: { id: 'a2' }, cursor: 'r2' });
  });

  it('reads again every 3 s while running and every 15 s otherwise, naming its cursor, adding what was added and taking a new state', async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => read(sub('a1'), 'r1', [{ role: 'assistant', text: 'one' }]));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.conversationCalls()).toHaveLength(1);

    t.answers.push((input) => (expect(input['after']).toBe('r1'), read(sub('a1', { state: 'finished' }), 'r2', [{ role: 'assistant', text: 'one' }, { role: 'tool', text: 'two' }], 0)));
    await vi.advanceTimersByTimeAsync(RUNNING_READ_MS);
    expect(t.conversationCalls()).toHaveLength(2);
    expect(t.feature.shown()).toMatchObject({ subagent: { state: 'finished' }, cursor: 'r2', entries: [{ role: 'assistant', text: 'one' }, { role: 'tool', text: 'two' }] });

    t.answers.push(() => read(sub('a1', { state: 'finished' }), 'r2', [{ role: 'tool', text: 'two' }], 1));
    await vi.advanceTimersByTimeAsync(RUNNING_READ_MS);
    expect(t.conversationCalls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(IDLE_READ_MS - RUNNING_READ_MS);
    expect(t.conversationCalls()).toHaveLength(3);
  });

  it('reads once more after its session ends, then no more', async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => read(sub('a1', { state: 'unknown' }), 'r1', []));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);

    t.answers.push(() => read(sub('a1', { state: 'unknown' }), 'r2', [{ role: 'assistant', text: 'last words' }], 0));
    t.emit({ type: 'session', session: session({ id: 's', state: 'ended', harness: 'claude' }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.conversationCalls()).toHaveLength(2);
    expect(t.feature.shown()).toMatchObject({ last: true, entries: [{ text: 'last words' }] });

    await vi.advanceTimersByTimeAsync(IDLE_READ_MS * 3);
    expect(t.conversationCalls()).toHaveLength(2);
  });

  it('starts no read while hidden for a choice that replaced an outstanding one, nor for a pending choice whose scope came, and reads each once shown', async () => {
    const t = setup();
    let release: (answer: Answer) => void = () => {};

    t.hello();
    t.answers.push(() => new Promise<Answer>((done) => (release = done)));
    t.feature.choose('s', 'a1');
    t.feature.choose('s', 'a2');
    t.document.hidden = true;
    t.document.listeners.forEach((listener) => listener());
    release(read(sub('a1'), 'r1', []));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.conversationCalls().map((one) => one.input['id'])).toEqual(['a1']);

    t.answers.push(() => read(sub('a2'), 'r2', []));
    t.document.hidden = false;
    t.document.listeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.conversationCalls().map((one) => one.input['id'])).toEqual(['a1', 'a2']);
    expect(t.feature.shown()).toMatchObject({ key: { id: 'a2' }, cursor: 'r2' });

    // Another session's subagent: its scope comes while the page is hidden.
    t.feature.choose('s0', 'b1');
    t.document.hidden = true;
    t.hello('s0', 'ended');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.feature.shown()?.key.id).toBe('b1');
    expect(t.conversationCalls()).toHaveLength(2);

    t.answers.push(() => read(sub('b1'), 'r3', []));
    t.document.hidden = false;
    t.document.listeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.conversationCalls().map((one) => one.input['id'])).toEqual(['a1', 'a2', 'b1']);
  });

  it('reads nothing while the page is hidden, and again once it shows', async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => read(sub('a1'), 'r1', []));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);
    t.document.hidden = true;
    t.document.listeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(IDLE_READ_MS * 2);
    expect(t.conversationCalls()).toHaveLength(1);

    t.answers.push(() => read(sub('a1'), 'r1'));
    t.document.hidden = false;
    t.document.listeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(t.conversationCalls()).toHaveLength(2);
  });

  it('keeps one read out at a time, never reads after the page closes, and reads no more after the read past its end when shown again', async () => {
    const t = setup();
    let release: (answer: Answer) => void = () => {};

    t.hello();
    t.answers.push(() => new Promise<Answer>((done) => (release = done)));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);
    // Shown again while the first read is out: no second read overlaps it.
    t.document.listeners.forEach((listener) => listener());
    t.feature.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.conversationCalls()).toHaveLength(1);

    // The page closes while it is out: its answer schedules nothing.
    t.close();
    release(read(sub('a1'), 'r1', []));
    await vi.advanceTimersByTimeAsync(IDLE_READ_MS * 2);
    expect(t.conversationCalls()).toHaveLength(1);

    const ended = setup();

    ended.hello('s', 'ended');
    ended.answers.push(() => read(sub('a1', { state: 'unknown' }), 'r1', []));
    ended.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(ended.feature.shown()?.last).toBe(true);
    ended.document.listeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(0);
    expect(ended.conversationCalls()).toHaveLength(1);
  });

  it('keeps a failed read\'s cause, which Retry reads again', async () => {
    const t = setup();

    t.hello();
    t.answers.push(() => ({ failed: { status: 409, body: { error: "Codex's record does not show where this subagent's own work starts." } } }));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.feature.shown()?.error).toBe("Codex's record does not show where this subagent's own work starts.");

    t.answers.push(() => read(sub('a1'), 'r1', [{ role: 'assistant', text: 'ok' }]));
    t.feature.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.feature.shown()).toMatchObject({ error: null, entries: [{ text: 'ok' }] });
  });

  it('goes back to the subagent above it, then to its session, and stops reading when the page shows another session', async () => {
    const t = setup();

    t.hello();
    await t.feature.readLists();
    t.answers.push(() => read(sub('a2', { parent: 'a1' }), 'r', []));
    t.feature.choose('s', 'a2');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.feature.shown()?.subagent?.parent).toBe('a1');

    t.answers.push(() => read(sub('a1'), 'r', []));
    t.feature.back();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.feature.shown()?.key.id).toBe('a1');
    expect(t.feature.shown()?.subagent?.parent ?? null).toBeNull();

    t.feature.back();
    expect(t.feature.shown()).toBeNull();

    t.answers.push(() => read(sub('a1'), 'r', []));
    t.feature.choose('s', 'a1');
    await vi.advanceTimersByTimeAsync(0);
    t.hello('s0', 'ended');
    expect(t.feature.shown()).toBeNull();
    await vi.advanceTimersByTimeAsync(IDLE_READ_MS);
    expect(t.conversationCalls()).toHaveLength(3);
    t.close();
  });
});
