import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import type { TurnView } from '@volant/shared/routes/conversationRoutes';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { cardHandlers, markdownHandlers, message, NOTHING, reply, scope, session, stageChapter, startChapter, timelineHandlers, timelineUi, turnView, updateChapter } from '../../test/pageFixtures.js';
import { pageKey } from '../../test/pageKeys.js';
import { webSettings } from '../../settings/webSettings.js';
import { Store } from '../../shell/store.js';
import { NO_SESSION } from '../sessionSlice.js';
import { callText, joined, renderTimeline } from '../timeline.js';
import type { TimelineActions, TimelineData } from '../timeline.js';
import { timelineView } from '../timelineView.js';
import type { ToolCallsRead } from '../toolCalls.js';

const update = (id: string, ord: number, patch: Parameters<typeof reply>[2] = {}) => reply(id, ord, { kind: 'aside', opening: `update ${id}`, ...patch });

/** A finished turn: Start's 3 calls, update a1 heading 4, stage st1 heading 2, update a2 with none, then its final reply r1. */
const ITEMS = [message('m1', 1), update('a1', 2), update('a2', 3), reply('r1', 4)];
const FINISHED = turnView('m1', [startChapter('m1', 3), updateChapter('a1', 4), stageChapter('st1', '2/3 writing tests', 2), updateChapter('a2', 0)], { finalReplyId: 'r1' });

/** Draws the timeline into a new host, idle with Focus mode on unless `data` says otherwise; gives the host and the actions it calls. */
function drawn(data: Partial<TimelineData>, actions: TimelineActions = timelineHandlers(), host = document.body.appendChild(document.createElement('div'))) {
  render(
    <MarkdownLinksContext.Provider value={markdownHandlers()}>
      {renderTimeline({ ...NOTHING, connected: true, scope, session: session({ state: 'idle' }), items: ITEMS, chapters: [FINISHED], focusMode: true, ...timelineUi(), asker: 'Claude', drafting: false, now: Date.now(), ...data }, actions, cardHandlers())}
    </MarkdownLinksContext.Provider>,
    host,
  );
  return { host, actions };
}

/** The timeline's rows: a fold as its line's text and whether it is open, any other item by its ID or class. */
const rows = (host: HTMLElement): string[] =>
  [...host.querySelectorAll<HTMLElement>('.timeline > li')].map((row) => {
    const fold = row.querySelector<HTMLDetailsElement>(':scope > details');

    return row.classList.contains('turn') ? `${fold!.open ? 'v' : '>'} ${fold!.querySelector('summary')!.textContent}` : (row.dataset['id'] ?? row.className);
  });

/** A turn fold's chapters: each update by its ID, a stage line by its text, a calls line by its text and whether it is open. */
const chapters = (host: HTMLElement): string[] =>
  [...host.querySelectorAll<HTMLElement>('.turn-chapters > li')].map((row) => {
    const fold = row.querySelector<HTMLDetailsElement>(':scope > details');

    return fold !== null ? `${fold.open ? 'v' : '>'} ${fold.querySelector('summary')!.textContent}` : row.classList.contains('stage-line') ? row.querySelector('.stage-text')!.textContent! : row.dataset['id']!;
  });

/** Lets the page's reads answer and Preact draw what they set. */
const settled = () => new Promise((done) => setTimeout(done, 0));

describe("a turn's fold", () => {
  it("shows its updates' and stage reports' time, and Copy, only with message times on", () => {
    const { host } = drawn({ messageTimes: true });

    expect(host.querySelectorAll('.turn-chapters > .reply .meta .copy, .turn-chapters > .stage-line .meta .stamp')).toHaveLength(host.querySelectorAll('.turn-chapters > .reply, .turn-chapters > .stage-line').length);
  });

  it('says what a call did by its tool, and leaves any other label as it is', () => {
    expect(['Bash: npm test', 'Shell: git status', 'Read: src/a.ts', 'Edit: src/a.ts', 'Write: b.md', 'Grep: Bash: x', 'docs.search: x', 'Bash', 'constructor: x'].map(callText)).toEqual(['Ran npm test', 'Ran git status', 'Read src/a.ts', 'Edited src/a.ts', 'Wrote b.md', 'Grep: Bash: x', 'docs.search: x', 'Bash', 'constructor: x']);
  });

  it('folds a finished turn into one closed line under its message with Focus mode on, its final reply after it at full weight', () => {
    const { host } = drawn({});

    expect(rows(host)).toEqual(['day', 'm1', '> Worked for 32m · 3 updates · 9 tool calls', 'r1']);
    // Only what it did and for how long stands out.
    expect(host.querySelector('.turn-counts')!.textContent).toBe(' · 3 updates · 9 tool calls');
    expect(host.querySelector('.timeline > li[data-id="r1"]')!.className).toBe('reply');
    // Its updates are in the fold, not the timeline.
    expect(host.querySelector('.timeline > li[data-id="a1"]')).toBeNull();
  });

  it('draws a final reply the session wrote as an aside at full weight, as the newest reply', () => {
    const long = { opening: 'Fixed it.\n\nMore.\n\nAnd more.\n\nAnd still more.', primaryResponse: 'Fixed it.' };
    const items = [message('m0', 1), reply('r0', 2, long), message('m1', 3), update('a1', 4), reply('r1', 5, { kind: 'aside', ...long })];
    const chapters = [turnView('m0', [startChapter('m0', 1)], { finalReplyId: 'r0' }), turnView('m1', [updateChapter('a1', 2)], { finalReplyId: 'r1' })];
    const { host } = drawn({ items, chapters });

    expect(host.querySelector('.timeline > li[data-id="r1"]')!.className).toBe('reply');
    // The final reply is the newest, so the reply before it folds.
    expect(host.querySelector('.timeline > li[data-id="r0"]')!.className).toBe('reply folded');
  });

  it('opens a finished turn to its chapters with Focus mode off, each update or stage line with its calls line closed', () => {
    const { host } = drawn({ focusMode: false });

    expect(rows(host)[2]).toBe('v Worked for 32m · 3 updates · 9 tool calls');
    // Start first; an update with no calls after it is a plain row; the update draws as an aside with Copy.
    expect(chapters(host)).toEqual(['> Start · 3 tool calls · 1m', 'a1', '> 4 tool calls · 1m', '2/3 writing tests', '> 2 tool calls · 1m', 'a2']);
    expect(host.querySelector('.turn-chapters > li[data-id="a1"]')!.className).toBe('reply aside');
    // No line for Copy and the time stands between an update and its calls.
    expect(host.querySelector('.turn-chapters > li .meta')).toBeNull();
    expect([...host.querySelectorAll('.chapter-calls summary')].map((line) => [...line.children].map((part) => part.className))).toContainEqual(['codicon codicon-terminal calls-icon', 'calls-label', 'codicon codicon-chevron-right fold-chevron']);
  });

  it("keeps a turn whose only chapter is Start as its calls line, closed with Focus mode on or off, and draws no fold for a turn with no chapters", () => {
    const calls = turnView('m1', [startChapter('m1', 7)], { finalReplyId: 'r1' });

    for (const focusMode of [true, false]) {
      const { host } = drawn({ focusMode, items: [message('m1', 1), reply('r1', 4)], chapters: [calls] });

      expect(rows(host)).toEqual(['day', 'm1', '> Worked for 32m · 7 tool calls', 'r1']);
      expect(host.querySelector('.turn-fold')).toBeNull();
    }

    expect(rows(drawn({ items: [message('m1', 1), reply('r1', 4)], chapters: [turnView('m1', [], { finalReplyId: 'r1' })] }).host)).toEqual(['day', 'm1', 'r1']);
  });

  it('keeps an opened turn open and a closed one closed whatever Focus mode says, and leaves a calls line closed until opened', () => {
    expect(rows(drawn({ open: new Set(['turn:m1']) }).host)[2]).toMatch(/^v /);
    expect(rows(drawn({ focusMode: false, open: new Set(['closed:turn:m1']) }).host)[2]).toMatch(/^> /);
    expect(chapters(drawn({ focusMode: false, open: new Set(['chapter:a1']) }).host)[2]).toBe('v 4 tool calls · 1m');
  });

  it("marks the unread updates a closed fold hides on its line, and leaves out every other row", () => {
    const { host } = drawn({ items: [message('m1', 1), update('a1', 2, { unread: true }), update('a2', 3, { unread: true }), reply('r1', 4, { unread: true })] });

    expect(host.querySelector<HTMLElement>('.timeline > li.turn')!.dataset['unread']).toBe('a1 a2');
    expect([...host.querySelectorAll<HTMLElement>('.timeline > li[data-unread]')].map((row) => row.dataset['unread'])).toEqual(['a1 a2', 'r1']);
  });

  it('keeps questions, notes and full-weight replies mid-turn after the fold in their order, and starts a page mid-turn with its fold', () => {
    const asks = update('q1', 3, { opening: 'One thing.\n\n1. **Scope.** Fix the callers now? {#other-callers}\n   - A) Yes (recommended) — one commit.\n   - B) No — later.' });
    const items = [message('m1', 1), update('a1', 2), asks, reply('n1', 4, { kind: 'note' }), reply('mid', 5), update('a2', 6), reply('r1', 7)];
    const turn = turnView('m1', [updateChapter('a1', 2), updateChapter('a2', 1)], { finalReplyId: 'r1' });

    expect(rows(drawn({ items, chapters: [turn] }).host)).toEqual(['day', 'm1', '> Worked for 32m · 2 updates · 3 tool calls', 'q1', 'n1', 'mid', 'r1']);
    // A page whose turn message is on an earlier page draws the fold before the turn's first item here.
    expect(rows(drawn({ items: items.slice(5), chapters: [turn] }).host)).toEqual(['day', '> Worked for 32m · 2 updates · 3 tool calls', 'r1']);
  });

  it("counts a running turn's calls under each update as they come, in a line that opens and stays open in the fold", () => {
    const running = session({ state: 'running', activity: 'Bash: npm test' });
    const items = [message('m1', 1), update('a1', 2)];
    const draw = (count: number, host?: HTMLDivElement) => drawn({ session: running, items, chapters: [turnView('m1', [updateChapter('a1', count)], { finished: false, live: 1 })], open: new Set(['chapter:a1']) }, timelineHandlers(), host);
    const { host } = draw(1);
    const line = () => host.querySelector('.timeline > .live-calls')!;

    expect(rows(host)).toEqual(['day', 'm1', 'a1', 'calls:chapter:a1', 'working']);
    expect(line().querySelector('.calls-label')!.textContent).toMatch(/^1 tool call · /);
    expect(line().querySelector('summary > .codicon-terminal')).not.toBeNull();
    // Its update keeps Copy and the time while the turn runs.
    expect(host.querySelector('li[data-id="a1"] .meta .copy')).not.toBeNull();

    const kept = line();

    draw(3, host);
    expect(line()).toBe(kept);
    expect(line().querySelector('.calls-label')!.textContent).toMatch(/^3 tool calls · /);

    const ended = drawn({ focusMode: false, items: [...items, reply('r1', 4)], chapters: [turnView('m1', [updateChapter('a1', 3)], { finalReplyId: 'r1' })], open: new Set(['chapter:a1']) });

    expect(ended.host.querySelector('.timeline > .live-calls')).toBeNull();
    expect(ended.host.querySelector<HTMLDetailsElement>('.turn-chapters .calls-fold')!.open).toBe(true);
  });

  it('leaves a running turn in place with every text as a reply, then folds its work once, muted, as it ends', () => {
    const running = session({ state: 'running', activity: 'Bash: npm test and 1 more' });
    const items = [message('m1', 1), update('a1', 2), update('a2', 3)];
    const turn = turnView('m1', [updateChapter('a1', 0), updateChapter('a2', 0)], { finished: false, live: 2 });
    const look = (host: HTMLElement, id: string) => host.querySelector(`li[data-id="${id}"]`)!.className;

    for (const focusMode of [true, false]) {
      const { host } = drawn({ focusMode, session: running, items, chapters: [turn] });

      expect(rows(host)).toEqual(['day', 'm1', 'a1', 'a2', 'working']);
      expect([look(host, 'a1'), look(host, 'a2')]).toEqual(['reply', 'reply']);
      expect(host.querySelector('.working')!.textContent).toBe('Bash: npm test and 1 more');
    }

    // Still being written, and confirmed as an update before the server says so, it looks the same.
    expect(look(drawn({ session: running, items: [...items, reply('a3', 4, { provisional: true })], chapters: [turn] }).host, 'a3')).toBe('reply');
    expect(look(drawn({ session: running, items: [...items, update('a3', 4)], chapters: [turn] }).host, 'a3')).toBe('reply');

    const ended = drawn({ items: [...items, reply('r1', 4)], chapters: [turnView('m1', [updateChapter('a1', 1), updateChapter('a2', 2)], { finalReplyId: 'r1', live: 0 })] });

    expect(rows(ended.host)).toEqual(['day', 'm1', '> Worked for 32m · 2 updates · 3 tool calls', 'r1']);
    expect([look(ended.host, 'a1'), look(ended.host, 'r1')]).toEqual(['reply aside', 'reply']);
  });

  it('counts only what a line holds while its turn goes on below it', () => {
    const turn = turnView('m1', [updateChapter('a1', 4), updateChapter('a2', 0)], { finished: false, live: 1 });

    expect(rows(drawn({ session: session({ state: 'running' }), items: [message('m1', 1), update('a1', 2), reply('r0', 3), update('a2', 4)], chapters: [turn] }).host)).toEqual(['day', 'm1', expect.stringMatching(/^> Worked for \d+[sm] · 1 update · 4 tool calls$/), 'r0', 'a2', 'working']);
  });

  it("keeps the newest reply's details open while text is written, an update comes or a question is asked in a running turn", () => {
    const long = { opening: 'Fixed.\n\nA.\n\nB.\n\nC.\n\nD.\n\nE.', primaryResponse: 'Fixed.' };
    const items = [message('m0', 1), reply('r0', 2, long), message('m1', 3)];
    const chapters = [turnView('m0', [], { finalReplyId: 'r0' }), turnView('m1', [], { finished: false, live: 0 })];
    const look = (more: typeof items, state: 'running' | 'idle') => drawn({ session: session({ state }), items: [...items, ...more], chapters }).host.querySelector('li[data-id="r0"]')!.className;

    expect(look([], 'running')).toBe('reply');
    expect(look([reply('x', 4, { provisional: true })], 'running')).toBe('reply');
    expect(look([update('x', 4)], 'running')).toBe('reply');
    expect(look([reply('x', 4)], 'idle')).toBe('reply folded');
  });
});

describe("a chapter's calls", () => {
  /** Draws the turn with Start's calls line open, its reads answered by `answers` in turn. */
  const opened = (count: number, ...answers: ToolCallsRead[]) => {
    const actions = timelineHandlers();
    const read = vi.mocked(actions.toolCalls);

    for (const answer of answers) read.mockResolvedValueOnce(answer);
    return { ...drawn({ items: [message('m1', 1), reply('r1', 2)], chapters: [turnView('m1', [startChapter('m1', count)], { finalReplyId: 'r1' })], open: new Set(['chapter:m1:start']) }, actions), read };
  };
  const lines = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('.call')].map((line) => line.textContent.replace(/^Ran /, 'Bash: '));
  const labels = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => `Bash: echo ${from + at}`);

  it('reads its newest 20 as it opens, one line each with its whole text as the tooltip, then up to 100 earlier at a time', async () => {
    const { host, read } = opened(125, { calls: labels(105, 125), more: 105 }, { calls: labels(5, 105), more: 5 }, { calls: labels(0, 5), more: 0 });

    expect(host.querySelector('.calls-note')?.textContent).toBe('Reading…');
    await vi.waitFor(() => expect(lines(host)).toHaveLength(20));
    expect(read.mock.calls[0]).toEqual(['chapter:m1:start', null]);
    expect(host.querySelector<HTMLElement>('.call')!.dataset['tip']).toBe('Ran echo 105');
    host.querySelector<HTMLButtonElement>('.calls-earlier')!.click();
    await vi.waitFor(() => expect(lines(host)).toHaveLength(120));
    expect(read.mock.calls[1]).toEqual(['chapter:m1:start', 105]);
    expect(host.querySelector('.calls-earlier')!.textContent).toBe('Show 5 earlier');
    host.querySelector<HTMLButtonElement>('.calls-earlier')!.click();
    await vi.waitFor(() => expect(lines(host)).toEqual(labels(0, 125)));
    expect(host.querySelector('.calls-earlier')).toBeNull();
  });

  it('adds new calls under those shown, and an earlier page above them, whichever answers first', async () => {
    const actions = timelineHandlers();
    const read = vi.mocked(actions.toolCalls);
    const answers: Array<(answer: ToolCallsRead) => void> = [];
    const host = document.body.appendChild(document.createElement('div'));
    const draw = (count: number) => drawn({ items: [message('m1', 1), reply('r1', 2)], chapters: [turnView('m1', [startChapter('m1', count)], { finalReplyId: 'r1' })], open: new Set(['chapter:m1:start']) }, actions, host);

    read.mockImplementation(() => new Promise((done) => answers.push(done)));
    draw(30);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]!({ calls: labels(10, 30), more: 10 });
    await vi.waitFor(() => expect(lines(host)).toHaveLength(20));
    host.querySelector<HTMLButtonElement>('.calls-earlier')!.click();
    // The chapter gains a call while the earlier page is read; its new read answers first.
    draw(31);
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2]!({ calls: labels(11, 31), more: 11 });
    await vi.waitFor(() => expect(lines(host)).toEqual(labels(10, 31)));
    answers[1]!({ calls: labels(0, 10), more: 0 });
    await vi.waitFor(() => expect(lines(host)).toEqual(labels(0, 31)));
    expect(host.querySelector('.calls-earlier')).toBeNull();
  });

  it.each([['in order', [0, 1]], ['out of order', [1, 0]]] as const)('keeps the newest calls when two reads of them answer %s', async (_, order) => {
    const actions = timelineHandlers();
    const answers: Array<(answer: ToolCallsRead) => void> = [];
    const host = document.body.appendChild(document.createElement('div'));
    const draw = (count: number) => drawn({ items: [message('m1', 1), reply('r1', 2)], chapters: [turnView('m1', [startChapter('m1', count)], { finalReplyId: 'r1' })], open: new Set(['chapter:m1:start']) }, actions, host);
    const settle = async () => {
      for (const at of order) {
        const from = answers.length - 2 + at;

        answers[from]!({ calls: labels(9 + from, 29 + from), more: 9 + from });
        await act(async () => {});
      }
    };

    vi.mocked(actions.toolCalls).mockImplementation(() => new Promise((done) => answers.push(done)));
    draw(29);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    draw(30);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    await settle();
    expect(lines(host).at(-1)).toBe('Bash: echo 29');
    expect(host.querySelector('.calls-note')).toBeNull();
  });

  it('joins a page by its place: the newest replaces calls it does not reach or that are gone, and an earlier one that does not touch is dropped', () => {
    const page = (from: number, to: number) => ({ calls: labels(from, to), more: from });

    expect(joined(page(5, 30), page(12, 32), false)).toEqual(page(5, 32));
    expect(joined(page(5, 30), page(40, 60), false)).toEqual(page(40, 60));
    expect(joined(page(5, 30), page(0, 12), false)).toEqual(page(0, 12));
    expect(joined(page(5, 30), page(0, 5), true)).toEqual(page(0, 30));
    expect(joined(page(40, 60), page(0, 5), true)).toEqual(page(40, 60));
  });

  it('says when the list is gone, and offers Retry when the read failed', async () => {
    expect(await (async () => {
      const { host } = opened(3, { gone: true });

      await vi.waitFor(() => expect(host.querySelector('.calls-note')?.textContent).toBe('The tool call list is no longer available.'));
      return host.querySelector('.call');
    })()).toBeNull();

    const failed = opened(3, { error: 'The transcript is busy.' }, { calls: labels(0, 3), more: 0 });

    await vi.waitFor(() => expect(failed.host.querySelector('.calls-note')?.textContent).toBe('The transcript is busy. Retry'));
    failed.host.querySelector<HTMLButtonElement>('.calls-link')!.click();
    await vi.waitFor(() => expect(lines(failed.host)).toEqual(labels(0, 3)));
    await settled();
  });
});

describe('Focus mode and the folds the operator toggled', () => {
  it('opens and closes untouched finished turns as the setting changes through hello and settings, keeping a fold the operator toggled', () => {
    const store = new Store();
    const settings = webSettings(store);
    const panel = document.body.appendChild(document.createElement('div'));
    const page = new AbortController();
    const shown = { ...NO_SESSION, scope, session: session({ state: 'idle' }), items: [...ITEMS, message('m2', 5), update('b1', 6), reply('r2', 7), message('m3', 8), update('c1', 9), reply('r3', 10)], chapters: [FINISHED, turnView('m2', [updateChapter('b1', 1)], { finalReplyId: 'r2' }), turnView('m3', [updateChapter('c1', 1)], { finalReplyId: 'r3' })] };
    const owners = {
      session: { get: () => shown },
      connection: { connected: () => true, key: () => pageKey('k') },
      settings,
      list: { shownHeader: () => null },
      asked: { get: () => ({ cards: new Map(), requestValues: new Map(), prompt: null }), owner: () => null, besides: () => new Map(), shown: () => ({ cards: new Map(), requestValues: new Map(), prompt: null }), cards: { pick: vi.fn(), step: vi.fn(), send: vi.fn(), dismiss: vi.fn(), comment: vi.fn(), dictated: vi.fn(), key: vi.fn() }, pressPromptKey: vi.fn(), requestValue: vi.fn(), answerRequest: vi.fn(), answerPermission: vi.fn(async () => null), answerServerRequest: vi.fn(async () => null) },
      console: { shows: () => false, open: vi.fn() },
      composer: { giveBack: vi.fn(), keyOf: String, pending: () => [], drafts: { drafting: () => false } },
      cards: { goto: vi.fn(), gotoMessage: vi.fn() },
      earlier: { read: vi.fn(async () => false) },
      calls: { read: vi.fn(async () => null) },
      documents: { openArtifact: vi.fn(), artifacts: () => [] },
      dictation: { view: () => null, start: vi.fn(), stop: vi.fn() },
      sessions: { open: vi.fn() },
    };
    const view = timelineView({ store, signal: page.signal, now: () => Date.now(), panel }, owners as never);
    const draw = () => render(<MarkdownLinksContext.Provider value={markdownHandlers()}>{view.tree()}</MarkdownLinksContext.Provider>, panel);
    const folds = () => [...panel.querySelectorAll<HTMLDetailsElement>('.turn-fold')].map((fold) => `${fold.dataset['fold']} ${fold.open ? 'open' : 'closed'}`);
    /** The operator opens or closes a turn's fold, as a click on its line does. */
    const toggle = (name: string, open: boolean) => {
      const fold = panel.querySelector<HTMLDetailsElement>(`.turn-fold[data-fold="${name}"]`)!;

      fold.open = open;
      fold.dispatchEvent(new Event('toggle'));
    };

    settings.apply({ type: 'hello', settings: { focusMode: true, messageTimes: false } } as PageEvent);
    draw();
    expect(folds()).toEqual(['turn:m1 closed', 'turn:m2 closed', 'turn:m3 closed']);
    toggle('turn:m2', true);
    settings.apply({ type: 'settings', settings: { focusMode: false, messageTimes: false } } as PageEvent);
    draw();
    expect(folds()).toEqual(['turn:m1 open', 'turn:m2 open', 'turn:m3 open']);
    toggle('turn:m3', false);
    // A settings event that leaves Focus mode out means on.
    settings.apply({ type: 'settings', settings: { messageTimes: false } } as PageEvent);
    draw();
    expect(folds()).toEqual(['turn:m1 closed', 'turn:m2 open', 'turn:m3 closed']);
    settings.apply({ type: 'hello', settings: { focusMode: false, messageTimes: false } } as PageEvent);
    draw();
    expect(folds()).toEqual(['turn:m1 open', 'turn:m2 open', 'turn:m3 closed']);
    // A fold drawn open by the setting is not taken as the operator's: turned back on, it closes again.
    settings.apply({ type: 'hello', settings: { focusMode: true, messageTimes: false } } as PageEvent);
    draw();
    expect(folds()).toEqual(['turn:m1 closed', 'turn:m2 open', 'turn:m3 closed']);
    page.abort();
  });

  it("holds back an unclear end of a running turn's last reply only, also once it is read from the transcript, and shows it whole when the turn ends", () => {
    const text = (state: 'running' | 'idle', provisional: boolean) =>
      drawn({ session: session({ state }), items: [message('m1', 1), reply('a', 2, { opening: 'First:\n1.' }), reply('b', 3, { opening: 'Last:\n1.', provisional })] }).host;
    const seen = (host: HTMLElement) => ['a', 'b'].map((id) => host.querySelector(`li[data-id="${id}"] .body`)!.textContent!.trim());

    for (const provisional of [true, false]) expect(seen(text('running', provisional))).toEqual(['First:\n1.', 'Last:']);
    expect(seen(text('idle', false))).toEqual(['First:\n1.', 'Last:\n1.']);
    // A message sent meanwhile leaves it the running turn's last reply.
    const joined = drawn({ session: session({ state: 'running' }), items: [message('m1', 1), reply('b', 2, { opening: 'Last:\n1.' }), message('m2', 3)], chapters: [turnView('m1', [], { finished: false, live: 0 }), turnView('m2', [], { finished: false, live: 0 })] }).host;

    expect(joined.querySelector('li[data-id="b"] .body')!.textContent!.trim()).toBe('Last:');
    // A turn just started leaves the final reply of the one before it whole.
    const next = drawn({ session: session({ state: 'running' }), items: [message('m1', 1), reply('a', 2, { opening: 'First:\n1.' }), message('m2', 3)] }).host;

    expect(next.querySelector('li[data-id="a"] .body')!.textContent!.trim()).toBe('First:\n1.');
  });
});
