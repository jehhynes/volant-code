// A subagent's conversation drawn by the timeline, folded as a session's is: from its entries (`subagentTimeline`) to the rows on the page.
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import type { SubagentEntry } from '@volant/shared/routes/subagentRoutes';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { cardHandlers, markdownHandlers, NOTHING, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { subagentTimeline } from '../subagents.js';
import { renderTimeline } from '../timeline.js';

const MINUTE = 60_000;
const START = Date.parse('2026-12-20T10:00:00.000Z');
const user = (text: string, minute?: number): SubagentEntry => ({ role: 'user', text, ...timed(minute) });
const said = (text: string, minute?: number): SubagentEntry => ({ role: 'assistant', text, ...timed(minute) });
const tool = (text: string, minute?: number, error?: string): SubagentEntry => ({ role: 'tool', text, ...(error === undefined ? {} : { error }), ...timed(minute) });
const timed = (minute?: number) => (minute === undefined ? {} : { at: START + minute * MINUTE });

const WORK = [user('Look', 0), tool('Read: a.ts', 1), said('Reading.', 2), tool('Bash: npm test', 3), tool('Read: b.ts', 5), said('Done.', 6)];

/** Draws a subagent's entries, those before `base` not sent, into `host`; gives the host. */
function drawn(entries: SubagentEntry[], { running = false, base = 0, open = new Set<string>(), host = document.body.appendChild(document.createElement('div')) as HTMLElement, actions = timelineHandlers() } = {}): HTMLElement {
  const view = subagentTimeline(entries, base, { harness: 'claude', sessionId: 's', name: 'Fix it' }, 'subagent:a1', START, running);

  act(() =>
    render(
      <MarkdownLinksContext.Provider value={markdownHandlers()}>
        {renderTimeline({ ...NOTHING, connected: true, scope, focusMode: true, ...timelineUi(), asker: 'Claude', drafting: false, now: START, open, ...view, session: session({ id: 'subagent:a1', state: running ? 'running' : 'idle', conversation: 'read-only', parent: { id: 's', name: 'Fix it' } }) }, actions, cardHandlers())}
      </MarkdownLinksContext.Provider>,
      host,
    ),
  );
  return host;
}

/** Each row: a fold or calls line by its text, any other item by its ID or class. */
const rows = (host: HTMLElement, list = '.timeline'): string[] =>
  [...host.querySelectorAll<HTMLElement>(`${list} > li`)].map((row) => row.querySelector(':scope > .turn-fold > summary, :scope > .calls-fold > summary')?.textContent ?? row.dataset['id'] ?? row.className);
const calls = (host: HTMLElement): string[] => [...host.querySelectorAll('.call')].map((one) => one.textContent!);

describe("a subagent's timeline", () => {
  it("folds a finished subagent's updates and tool calls under its task, with its last reply after the fold", () => {
    const host = drawn(WORK);

    expect(rows(host)).toEqual(['day', 'e0', 'Worked for 6m · 1 update · 3 tool calls', 'e5']);
    expect(rows(host, '.turn-chapters')).toEqual(['Start · 1 tool call · 2m', 'e2', '2 tool calls · 4m']);
  });

  it("keeps a running subagent's updates in place, each with its calls line under it", () => {
    expect(rows(drawn(WORK.slice(0, 5), { running: true }))).toEqual(['day', 'e0', 'Start · 1 tool call · 2m', 'e2', '2 tool calls · 3m', 'working']);
  });

  it('lists a chapter\'s calls from the entries it holds, and an error that comes later in a list already open, asking the server nothing', () => {
    const toolCalls = vi.fn();
    const actions = { ...timelineHandlers(), toolCalls };
    const open = new Set(['chapter:e2']);
    const host = drawn(WORK.slice(0, 5), { running: true, open, actions });

    expect(calls(host)).toEqual(['Ran npm test', 'Read b.ts']);
    drawn([...WORK.slice(0, 4), tool('Read: b.ts', 5, 'no such file')], { running: true, open, actions, host });
    expect(calls(host)).toEqual(['Ran npm test', 'Read b.ts · no such file']);
    expect(toolCalls).not.toHaveBeenCalled();
  });

  it('shows the calls that follow the entries it was not sent, while it runs and once it finished', () => {
    const cut = [tool('Read: a.ts', 1), tool('Read: b.ts', 2), said('Halfway.', 3), tool('Read: c.ts', 4)];

    expect(rows(drawn(cut, { running: true, base: 40 }))).toEqual(['day', 'omitted', 'Start · 2 tool calls · 2m', 'e42', '1 tool call · 1m', 'working']);
    expect(rows(drawn([...cut, said('Done.', 5)], { base: 40 }))).toEqual(['day', 'Worked for 4m · 1 update · 3 tool calls', 'omitted', 'e44']);
  });

  it('loses no call made before any message: the first is a note, which the others follow', () => {
    expect(rows(drawn([tool('Read: a.ts', 0), tool('Read: b.ts', 1)], { running: true }))).toEqual(['day', 'e0', 'Start · 1 tool call · 1m', 'working']);
  });

  it('folds the work before a second message only once a reply ended it, while the subagent runs', () => {
    const more = [user('Also this', 7), tool('Read: c.ts', 8)];

    // The message joined work in progress: that work stays in place.
    expect(rows(drawn([...WORK.slice(0, 5), ...more], { running: true }))).toEqual(['day', 'e0', 'Start · 1 tool call · 2m', 'e2', '2 tool calls · 3m', 'e5', 'Start · 1 tool call · 1m', 'working']);
    expect(rows(drawn([...WORK, ...more], { running: true }))).toEqual(['day', 'e0', 'Worked for 6m · 1 update · 3 tool calls', 'e5', 'e6', 'Start · 1 tool call · 1m', 'working']);
  });

  it('gives no duration where an older server sent no times', () => {
    const host = drawn(WORK.map(({ at: _, ...entry }) => entry as SubagentEntry));

    expect(rows(host)).toEqual(['day', 'e0', '1 update · 3 tool calls', 'e5']);
    expect(rows(host, '.turn-chapters')).toEqual(['Start · 1 tool call', 'e2', '2 tool calls']);
  });
});
