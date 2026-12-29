import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { startPage } from '../../main.js';
import { EMPTY_HISTORY_UI, entryShown, expandable, historyAction, historyUrl, needsYou, renderHistory, renderFiltersSheet, RUN_LIMIT } from '../history.js';
import type { HistoryHead, HistoryOpen } from '../history.js';
import { html } from '../../test/html.js';
import type { StateView } from '@volant/shared/routes/conversationRoutes';
import type { HistoryCategory, HistoryEntry, HistoryView } from '@volant/shared/routes/historyRoutes';
import type { PageGroup, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { t } from '../../language/pageTexts.js';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { expectWorking } from '../../test/working.js';
import { rendered } from '../../test/rendered.js';
import { extensionHost, GITHUB_ICON, resizeTo, serverAnswer, withoutWt } from '../../test/pageFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

class FakeSource {
  static last: FakeSource | null = null;
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(readonly url: string) {
    FakeSource.last = this;
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify({ type, ...(data as object) }) });
    }
  }

  close(): void {}
}

const T0 = new Date(2026, 9, 7, 9, 0, 0).getTime();
const MINUTE = 60_000;
const CATEGORIES: HistoryCategory[] = [
  { key: 'you', label: 'You', icon: 'account' },
  { key: 'session', label: 'Sessions', icon: 'terminal' },
  { key: 'ticket', label: 'Ticket', icon: 'issues' },
];
const entry = (key: string, at: number, patch: Partial<HistoryEntry> = {}): HistoryEntry => ({ key, at, category: 'you', icon: 'play', text: `Entry ${key}`, lines: [], detail: null, shortId: null, links: [], tone: null, refused: null, stateChange: false, stateId: null, stage: false, ...patch });
const view = (patch: Partial<HistoryView> = {}): HistoryView => ({
  key: 'gh 77',
  title: 'Inbox <badge>',
  url: 'https://github.com/o/r/issues/77',
  repo: 'r',
  status: 'Running',
  tone: 'accent',
  playbook: 'dev:build',
  facts: ['In your queue since 2026-10-07 09:00'],
  links: [{ label: 'Open ticket', icon: 'link-external', title: 'https://github.com/o/r/issues/77', open: { type: 'openUrl', url: 'https://github.com/o/r/issues/77' } }],
  sections: [
    {
      key: 'w1',
      workItemId: 1,
      title: 'dev:build',
      status: 'Running',
      tone: 'accent',
      facts: ['Started 09:00'],
      prompt: null,
      entries: [
        entry('a', T0),
        entry('b', T0 + 2 * MINUTE, { category: 'session', text: 'Session started', shortId: 'abc12345', detail: 'Which branch?', tone: 'warning', links: [{ label: 'Open', icon: 'folder-opened', title: 'D:/w1', open: { type: 'openFolder', path: 'D:/w1' } }] }),
        entry('c', T0 + 24 * 60 * MINUTE, { refused: 'Not now.', lines: ['gh 78 moved'] }),
      ],
    },
    { key: 'ticket', workItemId: null, title: 'Ticket', status: '', tone: null, facts: [], prompt: 'Fix the badge', entries: [entry('t', T0, { category: 'ticket', text: 'Volant Code first saw the ticket' })] },
  ],
  ...patch,
});
const open = (patch: Partial<HistoryOpen> = {}): HistoryOpen => ({ ticketId: 77, key: 'gh 77', view: view(), categories: CATEGORIES, error: null, ui: { ...EMPTY_HISTORY_UI }, ...patch });

const HEAD: HistoryHead = { key: 'gh 77', title: 'Inbox badge from the row', sourceKind: 'github', sourceIcon: GITHUB_ICON, playbook: 'dev:build', status: 'Running', needsYou: null, workItemId: 1 };
const pinned = (patch: Partial<StateView> = {}): StateView => ({ id: 'st-1', sessionId: 's1', at: T0 - 4 * MINUTE, headline: '2/5 fixing tests', stale: null, shortId: 'abc12345', endedAt: null, ...patch });
const draw = (o: HistoryOpen | null, state: StateView | null = null, head: Partial<HistoryHead> = {}, now = T0 + 25 * 60 * MINUTE, local = true): HTMLElement => {
  const root = document.createElement('div');

  root.innerHTML = html(renderHistory(o, state, now, { ...HEAD, ...head }, local));
  return root;
};
const texts = (root: HTMLElement, selector: string): string[] => [...root.querySelectorAll(selector)].map((one) => one.textContent ?? '');

describe("the page's History", () => {
  it("marks a child session's entries with the child mark, and any other entry with its codicon", () => {
    const entries = [entry('c', T0, { category: 'session', icon: 'type-hierarchy-sub', text: 'Session c1, child of session s1' }), entry('o', T0 + MINUTE, { category: 'session', icon: 'play' })];
    const root = draw(open({ view: view({ sections: [{ ...view().sections[0]!, entries }] }) }));

    expect(root.querySelector('[data-entry="c"] .hist-dot > *')!.className).toBe('codicon codicon-child-session child-mark');
    expect(root.querySelector('[data-entry="c"] .hist-dot svg')).not.toBeNull();
    expect(root.querySelector('[data-entry="o"] .hist-dot > *')!.className).toBe('codicon codicon-play');
  });

  it('takes every text but the ticket and the entries the server words from the language files', () => {
    showPseudo();

    // The ticket's own text, and what the server words: its facts, statuses, entries and links.
    const data = 'h1, .hist-key, .hist-repo, .hist-head-links, .hist-meta, .hist-group-toggle, .hist-group-facts, .hist-prompt-text, .hist-entry:not(.pinned-stage) .hist-words, .hist-sid, .hist-lines, .hist-detail, .hist-entry-links, .hist-now-headline, time';
    const runs = Array.from({ length: RUN_LIMIT + 1 }, (_, at) => entry(`r${at}`, T0 + at * MINUTE, { category: 'session', stateChange: true }));
    const stage = entry('stage', T0 + 60 * MINUTE, { stage: true, stateId: 'st-9', refused: 'Not now.' });
    const run = view({ sections: [{ ...view().sections[0]!, prompt: 'Fix it', entries: [...runs, stage] }] });
    const drawn = [
      draw(open(), pinned()),
      draw(open({ view: run }), pinned({ stale: 'session', endedAt: T0 })),
      draw(open({ view: run }), pinned({ id: 'st-9', shortId: null })),
      draw(open({ ui: { ...EMPTY_HISTORY_UI, query: 'nothing matches', hidden: ['you'] } })),
      draw(open({ view: null })),
      draw(null),
    ];

    for (const root of drawn) expect(untranslated(root, data)).toEqual([]);

    const sheet = document.createElement('div');

    sheet.innerHTML = html(renderFiltersSheet(open({ ui: { ...EMPTY_HISTORY_UI, chips: true } }), true)!);
    expect(untranslated(sheet, 'none')).toEqual([]);
    expect(needsYou({ mark: { kind: 'review', glyph: '', title: '' } })).toMatch(/^\[.*\]$/);
  });

  it('heads the page with the key, repository, links, the title as its only h1, and one line of status, playbook and summary', () => {
    const root = draw(open());
    const headings = [...root.querySelectorAll('h1, h2, h3')];

    expect(root.querySelector('.history-view')?.getAttribute('aria-label')).toBe('gh 77 History');
    // The title is the page's first heading and stands above the pinned state; groups are h2, the pinned state's headline alone is h3.
    expect(headings[0]?.tagName).toBe('H1');
    expect(root.querySelectorAll('h1')).toHaveLength(1);
    expect(root.querySelector('h1')?.textContent).toBe('Inbox <badge>');
    expect(root.querySelector('.hist-head')!.compareDocumentPosition(root.querySelector('.hist-now')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(texts(root, 'h2 .hist-group-title')).toEqual(['dev:build', 'Ticket']);
    expect(root.querySelector('.hist-key')?.textContent).toBe('gh 77');
    expect(root.querySelector('.hist-key svg.source-logo.source-color path')?.getAttribute('d')).toBe(GITHUB_ICON.path);
    // A source without a logo, such as ad-hoc, shows the key alone.
    expect(draw(open(), null, { sourceKind: 'adhoc', sourceIcon: undefined }).querySelector('.hist-key')?.innerHTML).toBe('gh 77');
    expect(root.querySelector('.hist-repo')?.textContent).toBe('r');
    expect(texts(root, '.hist-meta > *')).toEqual(['Running', 'dev:build', 'In your queue since 2026-10-07 09:00']);
    expect(root.querySelector('.hist-head-links button.hist-link')?.getAttribute('data-url')).toBe('https://github.com/o/r/issues/77');
  });

  it('shows the head from the row before History loads, after a failed read, and for a row with no ticket History; a pool ticket has no state', () => {
    let root = draw(open({ view: null }), pinned());

    expect(root.querySelector('h1')?.textContent).toBe('Inbox badge from the row');
    expect(root.querySelector('.hist-key')?.textContent).toBe('gh 77');
    expect(texts(root, '.hist-meta > *')).toEqual(['Running', 'dev:build']);
    expect(root.querySelector('.hist-now .hist-now-headline')?.textContent).toBe('2/5 fixing tests');
    expect(root.querySelector('.hist-empty')?.textContent).toBe('Loading…');
    root = draw(open({ view: null, error: 'This environment does not have this ticket.' }), pinned());
    expect(root.querySelector('.hist-error')?.textContent).toBe('This environment does not have this ticket.');
    expect(root.querySelector('h1')?.textContent).toBe('Inbox badge from the row');
    expect(root.querySelector('.hist-empty')).toBeNull();
    root = draw(null, null);
    expect(root.querySelector('.history-view')?.getAttribute('aria-label')).toBe('gh 77 History');
    expect(root.querySelector('.hist-now.empty')?.textContent).toBe('No state yet.');
    expect(root.querySelector('.hist-empty')?.textContent).toBe('No History: this work item has no ticket.');
    root = draw(open(), null, { workItemId: null });
    expect(root.querySelector('.hist-now')).toBeNull();
    expect(root.querySelector('h1')?.textContent).toBe('Inbox <badge>');
  });

  it("replaces the status pill with Waiting on you while the row waits on the operator, and never names another group's status in the head", () => {
    expect(needsYou({ mark: { kind: 'permission', glyph: '', title: 'Approve a permission' } })).toBe('Waiting on you · permission prompt');
    expect(needsYou({ mark: { kind: 'question', glyph: '', title: '' } })).toBe('Waiting on you · question');
    // Approve sends the work on a send mark; a review mark may have nothing to approve.
    expect(needsYou({ mark: { kind: 'send', glyph: '', title: '' } })).toBe('Waiting on you · approval');
    expect(needsYou({ mark: { kind: 'review', glyph: '', title: '' } })).toBe('Waiting on you · review');
    expect(needsYou({ mark: { kind: 'running', glyph: '', title: '' }, questions: 2 })).toBe('Waiting on you · 2 questions');
    expect(needsYou({ mark: { kind: 'running', glyph: '', title: '' } })).toBeNull();
    expect(needsYou(null)).toBeNull();

    let root = draw(open(), null, { needsYou: 'Waiting on you · permission prompt' });

    expect(root.querySelector('.hist-meta .hist-pill')?.textContent).toBe('Waiting on you · permission prompt');
    expect(root.querySelector('.hist-meta .hist-pill')?.className).toContain('tone-warning');
    // History opened for an older work item: the head takes that work item's status and playbook, not the newest's.
    const older = view({ status: 'Running', playbook: 'dev:build', sections: [{ ...view().sections[0]!, key: 'w2', workItemId: 2, title: 'dev:build', status: 'Running' }, { ...view().sections[0]!, key: 'w1', workItemId: 1, title: 'dev:plan', status: 'Done', tone: 'success' }] });

    root = draw(open({ view: older }), pinned(), { playbook: null });
    expect(texts(root, '.hist-meta > *').slice(0, 2)).toEqual(['Done', 'dev:plan']);
    // Its group comes first, holding the pinned state, the newer ones after it in the server's order.
    expect([...root.querySelectorAll<HTMLElement>('.hist-group')].map((group) => group.dataset['section'])).toEqual(['w1', 'w2']);
    expect(root.querySelector('.hist-now')?.closest('.hist-group')?.getAttribute('data-section')).toBe('w1');
  });

  it('pins the state at the head of the open work item\'s timeline: Now, as of the last turn, or the last state', () => {
    let root = draw(open(), pinned(), {}, T0);
    const now = root.querySelector('.hist-now')!;

    expect(now.closest('[data-section]')?.getAttribute('data-section')).toBe('w1');
    expect(now.parentElement!.firstElementChild).toBe(now);
    // A state is its headline alone, never unread.
    expect(root.querySelectorAll('[data-unread], .unread-dot')).toHaveLength(0);
    expect(now.querySelector('.hist-now-label')?.textContent).toBe('Now');
    expect(now.querySelector('.hist-now-sub')?.textContent).toBe('State from session abc12345 · 4 min ago');
    expect(now.querySelector('h3')?.textContent).toBe('2/5 fixing tests');
    root = draw(open(), pinned({ stale: 'session', endedAt: new Date(2026, 9, 7, 9, 30).getTime() }), {}, T0);
    expect(root.querySelector('.hist-now')?.className).toBe('hist-now stale');
    expect(root.querySelector('.hist-now-label')?.textContent).toBe('Last state');
    expect(root.querySelector('.hist-now-sub')?.textContent).toBe('Session abc12345 ended 9:30 AM · state from 4 min ago');
    // Another session's state reads as any state: the sub line never depends on the session the page shows.
    root = draw(open(), pinned({ sessionId: 's0', shortId: '7c21', stale: 'session' }), {}, T0);
    expect(root.querySelector('.hist-now-sub')?.textContent).toBe('State from session 7c21 · 4 min ago');
    root = draw(open(), pinned({ sessionId: null, shortId: null, stale: 'session' }), {}, T0);
    expect(root.querySelector('.hist-now-sub')?.textContent).toBe('State from 4 min ago');
  });

  it('draws one timeline newest first: day headings, state entries as plain-text headlines with no Details, groups and their facts', () => {
    const states = [
      entry('s1', T0 + MINUTE, { category: 'state', icon: 'pulse', text: 'Oldest', stateId: 'r1' }),
      entry('s2', T0 + 2 * MINUTE, { category: 'state', icon: 'pulse', text: 'Second', stateId: 'r2' }),
      entry('s3', T0 + 3 * MINUTE, { category: 'state', icon: 'pulse', text: 'Third', stateId: 'r3' }),
      entry('s4', T0 + 4 * MINUTE, { category: 'state', icon: 'pulse', text: 'Fourth', stateId: 'r4' }),
      entry('g', T0 + 5 * MINUTE, { category: 'state', icon: 'pulse', text: 'Planning', stateId: 'stage-s1-5', stage: true }),
    ];
    const timeline = view({ sections: [{ ...view().sections[0]!, entries: [...view().sections[0]!.entries, ...states].sort((a, b) => a.at - b.at) }, view().sections[1]!, { key: 'w0', workItemId: 0, title: 'dev:plan', status: 'Done', tone: 'success', facts: ['Created 2026-10-06 09:00'], prompt: null, entries: [entry('p', T0 - 1440 * MINUTE, { category: 'state', icon: 'pulse', text: 'Plan written', stateId: 'p1' })] }] });
    const root = draw(open({ view: timeline }), pinned(), {}, T0 + 24 * 60 * MINUTE + MINUTE);

    expect(texts(root, '[data-section="w1"] .hist-entry .hist-words')).toEqual(['Entry c', 'Planning', 'Fourth', 'Third', 'Second', 'Session started', 'Oldest', 'Entry a']);
    expect(texts(root, '[data-section="w1"] .hist-day')).toEqual(['Today', 'Yesterday']);
    expect(root.querySelector('[data-entry="g"] .hist-tag')?.textContent).toBe('state report');
    // A state entry shows its headline and time only, as text, and neither it nor the pinned state opens anything (operator decision 2026-12-15).
    expect(root.querySelectorAll('.hist-entry details, .hist-entry .md-doc, .hist-entry button.hist-words, .hist-now button')).toHaveLength(0);
    expect(root.querySelector('[data-entry="s1"] time')?.textContent).toBe('9:01 AM');
    // The open work item's group carries no status pill, since the head says it; another shows its own and, closed, its last state and size.
    expect(root.querySelector('[data-section="w1"] .hist-pill')).toBeNull();
    expect(root.querySelector('[data-section="w1"] .hist-group-toggle')?.getAttribute('aria-expanded')).toBe('true');
    // A work item's group shows the work item's briefcase after its chevron; the ticket's group, which is no work item, does not.
    expect([...root.querySelectorAll('[data-section="w1"] .hist-group-toggle .codicon')].map((one) => one.className)).toEqual(['codicon codicon-chevron-down', 'codicon codicon-briefcase']);
    expect(root.querySelectorAll('[data-section="ticket"] .hist-group-toggle .codicon')).toHaveLength(1);
    expect(root.querySelector('[data-section="w0"] .hist-pill')?.textContent).toBe('Done');
    expect(root.querySelector('[data-section="w0"] .hist-group-facts')?.textContent).toBe('Created 2026-10-06 09:00 · Plan written · 1 entry');
    expect(root.querySelector('[data-section="w0"] .hist-group-facts span')?.getAttribute('data-tip')).toBe('Last state');
    expect(root.querySelector('[data-section="w0"] .hist-entry')).toBeNull();
    expect(root.querySelector('[data-section="ticket"] .hist-prompt')).toBeNull();
  });

  it("leaves the pinned reply state out of the timeline and names its stage entry Stage report, keeping that entry's attribution and details", () => {
    const entries = [
      entry('r', T0, { category: 'state', icon: 'pulse', text: '2/5 fixing tests', stateId: 'st-1' }),
      entry('g', T0 + MINUTE, { category: 'state', icon: 'pulse', text: 'Planning', stateId: 'stage-1', stage: true, shortId: 'abc12345', lines: ['Status: Running → Blocked'], refused: null }),
    ];
    let root = draw(open({ view: view({ sections: [{ ...view().sections[0]!, entries }] }) }), pinned());

    expect(root.querySelector('[data-entry="r"]')).toBeNull();
    expect(root.querySelector('[data-entry="g"] .hist-words')?.textContent).toBe('Planning');
    root = draw(open({ view: view({ sections: [{ ...view().sections[0]!, entries }] }) }), pinned({ id: 'stage-1' }));
    expect(root.querySelector('[data-entry="r"]')).not.toBeNull();
    expect(root.querySelector('[data-entry="g"]')?.className).toContain('pinned-stage');
    expect(root.querySelector('[data-entry="g"] .hist-words')?.textContent).toBe('State report');
    expect(root.querySelector('[data-entry="g"] .hist-sid')?.textContent).toBe('abc12345');
    expect(texts(root, '[data-entry="g"] .hist-lines li')).toEqual(['Status: Running → Blocked']);
  });

  it('puts the text filter and Filters, which counts the types hidden, on one row with no chips (the operator\'s decision, 2026-12-12)', () => {
    const root = draw(open({ ui: { ...EMPTY_HISTORY_UI, hidden: ['session'] } }), pinned());
    const row = root.querySelector<HTMLElement>('.hist-filter-row')!;
    const filters = row.querySelector<HTMLElement>('[data-action="history-chips"]')!;

    expect([...row.querySelectorAll('input, button')].map((one) => one.getAttribute('aria-label'))).toEqual(['Filter the timeline', 'Filters, 1 hidden']);
    expect(filters.classList.contains('bar-dropdown')).toBe(true);
    expect(filters.classList.contains('on')).toBe(true);
    expect(filters.getAttribute('aria-haspopup')).toBe('menu');
    expect(filters.querySelector('.bar-dropdown-count')?.textContent).toBe('1');
    expect(root.querySelector('.hist-toolbar .hist-chip, .hist-toolbar [data-action="history-all"]')).toBeNull();
  });

  it('filters by chip and text, a detail included, counting what matches, keeps the pinned state when a filter hides everything, and collapses a long run', () => {
    let root = draw(open({ ui: { ...EMPTY_HISTORY_UI, hidden: ['session'] } }), pinned());

    expect(root.querySelector('[data-section="w1"] .hist-group-facts')?.textContent).toBe('Started 09:00 · 2 of 3 match');
    expect(root.querySelector('[data-action="history-chips"]')?.getAttribute('aria-label')).toBe('Filters, 1 hidden');
    root = draw(open({ ui: { ...EMPTY_HISTORY_UI, query: 'nothing like this' } }), pinned());
    expect(root.querySelectorAll('.hist-entry')).toHaveLength(0);
    expect(root.querySelector('.hist-now-headline')?.textContent).toBe('2/5 fixing tests');
    expect(root.querySelector('[data-section="w1"] .hist-empty')?.textContent).toBe('No entries match. Reset filters');
    expect(entryShown(entry('x', T0, { detail: 'The retry loop' }), { ...EMPTY_HISTORY_UI, query: 'retry' })).toBe(true);
    expect(entryShown(entry('x', T0, { links: [{ label: 'PR #9', icon: 'git-pull-request', title: '', open: { type: 'openUrl', url: 'https://x' } }] }), { ...EMPTY_HISTORY_UI, query: 'pr #9' })).toBe(true);
    expect(entryShown(entry('x', T0, { category: 'state' }), { ...EMPTY_HISTORY_UI, hidden: ['state'] })).toBe(false);

    const states = Array.from({ length: RUN_LIMIT + 1 }, (_, index) => entry(`s${index}`, T0 + index * MINUTE, { category: 'session', stateChange: true }));
    const long = view({ sections: [{ ...view().sections[0]!, entries: states }] });

    root = draw(open({ view: long }));
    expect(root.querySelector('.hist-run summary')?.textContent).toBe(`${RUN_LIMIT + 1} session state changes, 9:00 AM to 9:05 AM`);
    expect(root.querySelector<HTMLDetailsElement>('.hist-run details')?.dataset['run']).toBe('s5');
    expect(root.querySelector<HTMLDetailsElement>('.hist-run details')?.open).toBe(false);
    expect(expandable(long, EMPTY_HISTORY_UI, HEAD, null, T0)).toMatchObject({ sections: { w1: true }, runs: ['s5'] });
    // A run the filter hides now is opened too, so clearing the filter shows it as Expand all left it.
    expect(expandable(long, { ...EMPTY_HISTORY_UI, query: 'nothing like this' }, HEAD, null, T0).runs).toEqual(['s5']);
    root = draw(open({ view: long, ui: { ...EMPTY_HISTORY_UI, runs: ['s5'] } }));
    expect(root.querySelector<HTMLDetailsElement>('.hist-run details')?.open).toBe(true);
    root = draw(open({ view: { ...long, sections: [{ ...long.sections[0]!, entries: states.slice(0, RUN_LIMIT) }] } }));
    expect(root.querySelector('.hist-run')).toBeNull();
  });

  it('draws each entry with its marks, details, lines and links, and opens a link where the page can', () => {
    const root = draw(open());

    expect(root.querySelector('[data-entry="b"]')?.className).toBe('hist-entry cat-session tone-warning');
    expect(root.querySelector('[data-entry="b"] .hist-sid')?.textContent).toBe('abc12345');
    expect(root.querySelector('[data-entry="b"] .hist-detail')?.textContent).toBe('Which branch?');
    expect(root.querySelector('[data-entry="c"] .refused-mark')?.textContent).toBe('refused');
    expect(texts(root, '[data-entry="c"] .hist-detail')).toEqual(['Not now.']);
    expect(root.querySelector('[data-entry="c"] .hist-lines li')?.textContent).toBe('gh 78 moved');
    expect(root.querySelector('[data-entry="b"] button.hist-link')?.getAttribute('data-action')).toBe('history-folder');
    expect(root.querySelector('[data-entry="b"] button.hist-link')?.getAttribute('data-tip')).toBe('D:/w1\nOpens the work item in VS Code.');
    expect(historyUrl({ label: 'f', icon: 'file', title: '', open: { type: 'openUrl', url: 'D:/report.md' } })).toBeNull();
    // A file opens in a file tab, a session in the conversation by its work item and Volant Code ID; a session without them opens nowhere.
    expect(historyAction({ label: 'f', icon: 'file', title: '', open: { type: 'openUrl', url: 'D:/report.md' } })).toEqual({ 'data-action': 'history-file', 'data-path': 'D:/report.md' });
    // A web link carries its label, which names its link tab.
    expect(historyAction({ label: 'PR #9', icon: 'git-pull-request', title: '', open: { type: 'openUrl', url: 'https://x.test/9' } })).toEqual({ 'data-action': 'history-open', 'data-url': 'https://x.test/9', 'data-label': 'PR #9' });
    expect(historyAction({ label: 's', icon: 'terminal', title: '', open: { type: 'open', sessionId: 'native-1', session: 's1', workItemId: 4 } })).toEqual({ 'data-action': 'history-session', 'data-work-item': '4', 'data-session': 's1' });
    expect(historyAction({ label: 's', icon: 'terminal', title: '', open: { type: 'open', sessionId: 'native-1' } })).toBeNull();
    expect(historyAction({ label: 's', icon: 'terminal', title: '', open: { type: 'open', sessionId: 'native-1', session: '', workItemId: 4 } })).toBeNull();
    expect(historyAction({ label: 'x', icon: 'x', title: '', open: { type: 'javascript' } })).toBeNull();
  });

  it("shows a folder link as text on a paired device's page, which cannot open VS Code", () => {
    const root = draw(open(), null, {}, T0 + 25 * 60 * MINUTE, false);

    expect(root.querySelector('[data-entry="b"] [data-action="history-folder"]')).toBeNull();
    expect(root.querySelector('[data-entry="b"] .hist-link.off')?.textContent).toBe('Open');
    expect(root.querySelector('[data-entry="b"] .hist-link.off')?.getAttribute('data-tip')).toBe('D:/w1');
    expect(historyAction({ label: 'Open', icon: 'folder-opened', title: '', open: { type: 'openFolder', path: 'D:/w' } }, false)).toBeNull();
  });
});

describe("the page's History tab in use", () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let answers: Record<string, { status: number; body: unknown; wait?: Promise<void> }>;
  let opened: string[];
  let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    answers = {};
    opened = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const start = (deps: Partial<Parameters<typeof startPage>[1]> = {}) => {
    const fetch = vi.fn(async (address: string, init?: { body?: string }) => {
      const url = withoutWt(address);
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const answer = Object.entries(answers).find(([name]) => url.endsWith(name))?.[1] ?? { status: 200, body: serverAnswer(url, init) };

      await ('wait' in answer ? answer.wait : undefined);

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => T0, openUrl: (url) => opened.push(url), ...deps });

    return { page, source: FakeSource.last! };
  };
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
  };
  const row = (patch: Partial<PageRow> = {}): PageRow => ({ workItemId: 1, ticketId: null, title: 'Inbox badge', priority: null, time: null, ticket: 'gh 77', sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: { ticketId: 77, key: 'gh 77' }, ...patch });
  const groups = (rows: PageRow[]): PageGroup[] => [{ key: 'progress', title: 'In progress', glyph: 'p', empty: null, rows }];
  const conversation = (workItemId: number) => ({ workItemId, title: `Item ${workItemId}`, sessionId: `s${workItemId}`, state: 'idle', conversation: 'full', unread: 0 });
  const scopeOf = (workItemId: number) => ({ kind: 'page', key: 'pk', folder: 'D:/w', title: `Item ${workItemId}`, scopeGen: workItemId, workItem: conversation(workItemId), workItemId, cwd: 'D:/w', worktrees: ['D:/w'], sessionFolder: 'D:/w', sessionId: `s${workItemId}` });
  const rows = [row(), row({ workItemId: 2, ticket: 'gh 78', history: { ticketId: 78, key: 'gh 78' } }), row({ workItemId: 3, history: null }), row({ workItemId: null, ticketId: 79, url: 'https://github.com/o/r/issues/79', history: { ticketId: 79, key: 'gh 79' } })];
  const hello = async (source: FakeSource, workItemId = 1) => {
    source.emit('hello', { key: 'pk', groups: groups(rows), scope: scopeOf(workItemId), sessions: [], items: [], more: false, status: null, artifacts: [] });
    await rendered();
  };
  const histories = () => posts.filter((one) => one.url === '/v1/conversation/page-history').map((one) => one.body['ticketId']);
  const historyTab = () => root.querySelector<HTMLElement>('[data-side="history"], [data-tab="history"]');
  /** Opens a work item as a click on its row does, then its stream's `hello`. */
  const openItem = async (source: FakeSource, workItemId: number) => {
    root.querySelector<HTMLElement>(`#list [data-action="select"][data-work-item="${workItemId}"]`)!.click();
    await rendered();
    await hello(source, workItemId);
  };
  /** Opens the History tab as the operator asks for it, from More, which selects it. */
  const openTab = async () => {
    act(() => root.querySelector<HTMLElement>('[data-action="tab-menu"]')!.click());
    await rendered();
    act(() => root.querySelector<HTMLElement>('.tab-menu [data-action="open-history"]')!.click());
    await rendered();
  };

  it('drops an answer that a later read overtook', async () => {
    const releases: Array<(body: unknown) => void> = [];
    const fetch = vi.fn((url: string, init?: { body?: string }) =>
      url.endsWith('/page-history')
        ? new Promise<Response>((resolve) => releases.push((body) => resolve({ status: 200, ok: true, json: async () => body } as unknown as Response)))
        : Promise.resolve({ status: 200, ok: true, json: async () => serverAnswer(url, init) } as unknown as Response),
    );
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => T0 });
    const source = FakeSource.last!;

    vi.useFakeTimers();
    await hello(source);
    await openTab();
    source.emit('list', { groups: groups(rows) });
    await rendered();
    await vi.advanceTimersByTimeAsync(1_000);
    await rendered();
    expect(releases).toHaveLength(2);
    releases[1]!({ view: view({ title: 'Newer' }), categories: CATEGORIES });
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    releases[0]!({ view: view({ title: 'Older' }), categories: CATEGORIES });
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('.history-view h1')?.textContent).toBe('Newer');
    page.close();
  });

  it("selects the open work item's History tab, follows its chips and filter, and reads it again only while it shows", async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    const { page, source } = start();

    await hello(source);
    // History has no tab until asked for, and reads nothing meanwhile.
    expect(historyTab()).toBeNull();
    await flush();
    expect(histories()).toEqual([]);
    await openTab();
    expect(historyTab()?.textContent).toBe('History');
    expect(historyTab()?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('.actions-menu')).toBeNull();
    // The head and the state stand at its top while the ticket's History loads.
    expect(root.querySelector('.history-pane .history-view h1')?.textContent).toBe('Item 1');
    expect(root.querySelector('.history-pane .history-view .hist-now.empty')).not.toBeNull();
    expect(root.querySelector('.history-pane .history-view > .hist-empty')?.textContent).toBe('Loading…');
    // No bar of its own: the tab names it, and its close mark closes it.
    expect(root.querySelector('.hist-bar, .hist-close')).toBeNull();
    expect(root.querySelector('.history-tab [data-action="close-history"]')?.getAttribute('aria-label')).toBe('Close History');
    await flush();
    expect(histories()).toEqual([77]);
    expect(root.querySelector('.history-view h1')?.textContent).toBe('Inbox <badge>');

    // A chip, the filter and a group the operator closed stay through the next read. On a phone the chips are in the filter sheet, which
    // Filters opens over the page and Done closes; Filters counts the types hidden.
    const filters = () => root.querySelector<HTMLElement>('.history-view [data-action="history-chips"]')!;
    const sheet = () => root.querySelector('#sheet-dialog .hist-filters-sheet');

    expect(root.querySelector('.history-view .hist-chip, .history-view [data-action="history-all"]')).toBeNull();
    filters().click();
    await rendered();
    expect(sheet()?.getAttribute('aria-modal')).toBe('true');
    sheet()!.querySelector<HTMLElement>('.hist-chip[data-category="session"]')!.click();
    await rendered();
    expect(filters().getAttribute('aria-label')).toBe('Filters, 1 hidden');
    expect(filters().querySelector('.bar-dropdown-count')?.textContent).toBe('1');
    [...sheet()!.querySelectorAll<HTMLElement>('.dialog-foot button')].find((one) => one.textContent?.trim() === t('common.done.label'))!.click();
    await rendered();
    expect(sheet()).toBeNull();
    expect(root.querySelector('[data-section="w1"] .hist-group-facts')?.textContent).toBe('Started 09:00 · 2 of 3 match');
    const filter = root.querySelector<HTMLInputElement>('.hist-filter')!;

    filter.value = 'first saw';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(root.querySelector('[data-section="ticket"] .hist-group-facts')?.textContent).toBe('1 entry');
    expect(root.querySelector('[data-section="w1"] .hist-group-facts')?.textContent).toBe('Started 09:00 · 0 of 3 match');
    const toggles = () => [...root.querySelectorAll('.hist-group-toggle')].map((one) => one.getAttribute('aria-expanded'));

    root.querySelector<HTMLElement>('[data-action="history-section"][data-section="w1"]')!.click();
    await rendered();
    expect(toggles()).toEqual(['false', 'false']);
    // Expand all and Collapse all are in the sheet, and close it.
    const all = async (which: 'open' | 'close') => {
      filters().click();
      await rendered();
      sheet()!.querySelector<HTMLElement>(`[data-action="history-all"][data-all="${which}"]`)!.click();
      await rendered();
      expect(sheet()).toBeNull();
    };

    await all('open');
    expect(toggles()).toEqual(['true', 'true']);
    await all('close');
    expect(toggles()).toEqual(['false', 'false']);
    await all('open');

    // A list change reads it again a second later, and so does the 30-second tick; a failed read keeps the view and says why.
    source.emit('list', { groups: groups(rows) });
    await rendered();
    source.emit('list', { groups: groups(rows) });
    await rendered();
    await vi.advanceTimersByTimeAsync(1_000);
    await rendered();
    expect(histories()).toEqual([77, 77]);
    answers['/page-history'] = { status: 409, body: { error: 'This environment does not have this ticket.' } };
    await vi.advanceTimersByTimeAsync(30_000);
    await rendered();
    expect(histories()).toEqual([77, 77, 77]);
    expect(root.querySelector('.hist-error')?.textContent).toBe('This environment does not have this ticket.');
    expect(root.querySelector('.history-view h1')).not.toBeNull();
    expect(root.querySelector<HTMLInputElement>('.hist-filter')!.value).toBe('first saw');

    // An http link opens in a tab.
    root.querySelector<HTMLElement>('.hist-head-links .hist-link')!.click();
    await rendered();
    expect(opened).toEqual(['https://github.com/o/r/issues/77']);

    // Another tab stops the reads, a list change included.
    root.querySelector<HTMLElement>('[data-tab="conversation"]')!.click();
    await rendered();
    expect(root.querySelector('.history-view')).toBeNull();
    source.emit('list', { groups: groups(rows) });
    await rendered();
    await vi.advanceTimersByTimeAsync(60_000);
    await rendered();
    expect(histories()).toEqual([77, 77, 77]);

    // Chosen again, it shows what it showed with the operator's settings, and reads again.
    answers['/page-history'] = { status: 200, body: { view: view({ title: 'Renamed' }), categories: CATEGORIES } };
    historyTab()!.click();
    await rendered();
    expect(root.querySelector('.history-view h1')?.textContent).toBe('Inbox <badge>');
    expect(filters().getAttribute('aria-label')).toBe('Filters, 1 hidden');
    await flush();
    expect(histories()).toEqual([77, 77, 77, 77]);
    expect(root.querySelector('.history-view h1')?.textContent).toBe('Renamed');
    page.close();
  });

  it('keeps the History it shows and says the read failed when the server answers in a form the page does not read', async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    const { page, source } = start();

    await hello(source);
    await openTab();
    await flush();
    expect(root.querySelector('.history-view h1')?.textContent).toBe('Inbox <badge>');
    // An entry whose detail is not text, which the filter could not search.
    const first = view().sections[0]!;

    answers['/page-history'] = { status: 200, body: { view: view({ title: 'Broken', sections: [{ ...first, entries: [{ ...first.entries[0]!, detail: 42 as unknown as string }] }] }), categories: CATEGORIES } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    source.emit('list', { groups: groups(rows) });
    await rendered();
    await vi.advanceTimersByTimeAsync(1_000);
    await rendered();
    expect(histories()).toEqual([77, 77]);
    expect(root.querySelector('.hist-error')?.textContent).toBe('Could not complete the action. Try again.');
    expect(warn.mock.calls).toEqual([['Volant Code: /v1/conversation/page-history answered in another form: view: sections: [0] entries: [0] detail: Expected text.']]);
    expect(root.querySelector('.history-view h1')?.textContent).toBe('Inbox <badge>');
    page.close();
  });

  it('shows a work item that the server answered opening in a form the page does not read as not opened, and opens it on Try again', async () => {
    answers['/select'] = { status: 200, body: { scopeGen: 'two' } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { page, source } = start();

    await hello(source);
    root.querySelector<HTMLElement>('#list [data-action="select"][data-work-item="2"]')!.click();
    await rendered();
    await vi.waitFor(() => expect(root.querySelector('.opening-failed')?.textContent).toContain('Could not complete the action. Try again.'));
    // The page's first open, of work item 1, got the same answer.
    expect(warn.mock.calls).toEqual(Array(2).fill(['Volant Code: /v1/conversation/select answered in another form: scopeGen: Expected a number.']));
    warn.mockRestore();
    answers['/select'] = { status: 200, body: { scopeGen: 2 } };
    // Try again opens the work item again, so it shows the work item's briefcase.
    expect(root.querySelector('.opening-failed [data-action="open-retry"] .codicon')?.className).toBe('codicon codicon-briefcase');
    root.querySelector<HTMLElement>('.opening-failed [data-action="open-retry"]')!.click();
    await rendered();
    await hello(source, 2);
    await vi.waitFor(() => expect(root.querySelector('.opening-failed')).toBeNull());
    expect(posts.filter((one) => one.url.endsWith('/select')).map((one) => one.body['workItemId'])).toEqual([1, 2, 2]);
    page.close();
  });

  it('reads History again soon after a new pinned state, not after the same state changes', async () => {
    vi.useFakeTimers();
    const older = Array.from({ length: 4 }, (_, index) => entry(`r${index}`, T0 + index * MINUTE, { category: 'state', icon: 'pulse', text: `State ${index}`, stateId: `r${index}` }));

    answers['/page-history'] = { status: 200, body: { view: view({ sections: [{ ...view().sections[0]!, entries: older }] }), categories: CATEGORIES } };
    const { page, source } = start();

    await hello(source);
    await openTab();
    await flush();
    expect(histories()).toEqual([77]);
    source.emit('state', { state: pinned({ id: 'st-9' }) });
    await rendered();
    source.emit('state', { state: pinned({ id: 'st-9', headline: '3/5 fixing tests' }) });
    await rendered();
    await vi.advanceTimersByTimeAsync(1_000);
    await rendered();
    expect(histories()).toEqual([77, 77]);
    source.emit('state', { state: pinned({ id: 'st-9', stale: 'session' }) });
    await rendered();
    await vi.advanceTimersByTimeAsync(1_000);
    await rendered();
    expect(histories()).toEqual([77, 77]);
    expect(root.querySelector('.hist-now-headline')?.textContent).toBe('2/5 fixing tests');

    page.close();
  });

   it("keeps whether each work item's History tab is open with its tabs, and closing one leaves the others' as they were", async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    let { page, source } = start();
    const kept = () => JSON.parse(localStorage.getItem('volant.tabs') ?? '{}') as Record<string, { parts: { history?: unknown }; tab?: string }>;

    await hello(source);
    await openTab();
    await flush();
    expect(kept()['w1']).toMatchObject({ parts: { history: { history: true } }, tab: 'history' });

    // Opened for one work item only: another has none, and the first has it again, the strip on the conversation.
    await openItem(source, 2);
    expect(historyTab()).toBeNull();
    expect(kept()['w2']!.parts).not.toHaveProperty('history');
    await openTab();
    await openItem(source, 1);
    expect(historyTab()?.getAttribute('aria-selected')).toBe('false');
    expect(root.querySelector('[data-tab="conversation"]')?.getAttribute('aria-selected')).toBe('true');

    // Its close mark closes it for that work item alone; the tab shown closed, the strip shows its neighbor or the conversation.
    historyTab()!.click();
    await rendered();
    root.querySelector<HTMLElement>('.history-tab [data-action="close-history"]')!.click();
    await rendered();
    expect(historyTab()).toBeNull();
    expect(root.querySelector('[data-tab="conversation"]')?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(root.querySelector('[data-tab="conversation"]'));
    expect(kept()['w1']!.parts).not.toHaveProperty('history');
    expect(kept()['w2']).toMatchObject({ parts: { history: { history: true } } });
    // No read while it is closed.
    const reads = histories().length;

    await vi.advanceTimersByTimeAsync(60_000);
    await rendered();
    expect(histories()).toHaveLength(reads);
    page.close();

    // A reload keeps each as it was left on this device.
    history.replaceState(null, '', '#w=2');
    ({ page, source } = start());
    await hello(source, 2);
    expect(historyTab()).not.toBeNull();
    await openItem(source, 1);
    expect(historyTab()).toBeNull();
    page.close();
  });

  it('shows and focuses History when an artifact opened after it is closed', async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    const { page, source } = start();

    await hello(source);
    source.emit('artifact', { artifact: { path: 'chat/a.md', owner: 'chat', kind: 'note', title: 'A', ext: 'md', type: 'markdown', updatedAt: 1 } });
    await rendered();
    await openTab();
    root.querySelector<HTMLElement>('#head .artifact-tab[data-path="chat/a.md"] .tab-open')!.click();
    await rendered();
    root.querySelector<HTMLElement>('#head [data-action="close-artifact"][data-path="chat/a.md"]')!.click();
    await rendered();
    // History is the closed tab's neighbor before it, so it shows, with the focus, rather than the conversation.
    expect(historyTab()?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(historyTab());
    page.close();
  });

  it('offers History in More, not in the header actions, for an open work item without a list row', async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope: scopeOf(1), sessions: [], items: [], more: false, state: pinned(), artifacts: [] });
    await rendered();
    expect(root.querySelector('.header [data-action="actions"]')).toBeNull();
    expect(historyTab()).toBeNull();
    act(() => root.querySelector<HTMLElement>('[data-action="tab-menu"]')!.click());
    await rendered();
    expect([...root.querySelectorAll('.tab-menu .menu-row')].map((one) => one.textContent)).toContain('History');
    act(() => root.querySelector<HTMLElement>('.tab-menu [data-action="open-history"]')!.click());
    await rendered();
    expect(historyTab()?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('.history-view .hist-now-headline')?.textContent).toBe('2/5 fixing tests');
    page.close();
  });

  it('does not read the Changes fallback again when the work item reopens after leaving it for History', async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    resizeTo(1800);
    await rendered();
    const { page, source } = start();
    const changesReads = () => posts.filter((one) => one.url === '/v1/conversation/changes?pageKey=pk').length;

    await hello(source);
    await flush();
    expect(changesReads()).toBe(1);
    await openTab();
    await flush();
    await openItem(source, 2);
    await flush();
    // Work item 2 has History closed, so its column falls back to Changes and reads it.
    expect(root.querySelector('#detail .changes-tab')?.getAttribute('aria-selected')).toBe('true');
    const reads = changesReads();

    expect(reads).toBeGreaterThan(1);
    await openItem(source, 1);
    await flush();
    // Back on work item 1, History shows again, and Changes, open only as the fallback before, is neither kept open nor read.
    expect(root.querySelector('#detail [data-side="history"]')?.getAttribute('aria-selected')).toBe('true');
    expect(JSON.parse(localStorage.getItem('volant.tabs')!)['w1']).toMatchObject({ parts: { repository: { changes: false }, history: { history: true } } });
    expect(changesReads()).toBe(reads);
    page.close();
  });

  it('opens History from its route and keeps it over a reload', async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    resizeTo(1800);
    await rendered();
    history.replaceState(null, '', '#w=1&t=history');
    let { page, source } = start();

    await hello(source);
    await flush();
    expect(root.querySelector('#detail [data-side="history"]')?.getAttribute('aria-selected')).toBe('true');
    expect(histories()).toEqual([77]);
    page.close();

    // The route without History, as a reload of the address keeps: the tab is still open, kept for the work item.
    history.replaceState(null, '', '#w=1');
    ({ page, source } = start());
    await hello(source);
    expect(root.querySelector('#detail [data-side="history"]')).not.toBeNull();
    page.close();
  });

  it('leaves the column on Changes when History is closed on a wide page', async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    resizeTo(1800);
    await rendered();
    const { page, source } = start();
    const side = () => root.querySelector('#detail [role="tab"][aria-selected="true"]');
    const changesReads = () => posts.filter((one) => one.url === '/v1/conversation/changes?pageKey=pk').length;

    source.emit('hello', { key: 'pk', groups: groups(rows), scope: scopeOf(1), sessions: [], items: [], more: false, state: pinned({ id: 'st-9' }), artifacts: [] });
    await rendered();
    await flush();
    // Closed, the column shows Changes, its first tab, and reads its list.
    expect(root.querySelector('#detail [data-side="history"]')).toBeNull();
    expect(side()?.classList.contains('changes-tab')).toBe(true);
    expect(changesReads()).toBe(1);
    expect(histories()).toEqual([]);

    // Opened from the menu it is selected after Changes; the close mark leaves the column on Changes again.
    await openTab();
    await flush();
    expect([...root.querySelectorAll('#detail .side-switch > [data-id]')].map((one) => one.getAttribute('data-id'))).toEqual(['changes', 'files', 'history']);
    expect(side()?.getAttribute('data-side')).toBe('history');
    expect(histories()).toEqual([77]);
    root.querySelector<HTMLElement>('#detail [data-action="close-history"]')!.click();
    await rendered();
    expect(side()?.classList.contains('changes-tab')).toBe(true);
    expect(root.querySelector('#detail [data-side="history"]')).toBeNull();
    page.close();
  });

  it("opens History chosen from another row's menu once that work item's hello has put its kept tabs back, kept or not", async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    const pick = async () => {
      act(() => void root.querySelector<HTMLElement>('#list .row[data-row="item:2"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      await rendered();
      act(() => root.querySelector<HTMLElement>('.row-menu [data-action="row-history"]')!.click());
      await rendered();
    };
    let { page, source } = start();

    // Work item 2 has kept tabs with History closed.
    await hello(source);
    await openItem(source, 2);
    await openItem(source, 1);
    await pick();
    source.emit('scope', { scope: scopeOf(2) });
    await rendered();
    await flush();
    await hello(source, 2);
    await flush();
    expect(historyTab()?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(historyTab());
    expect(histories()).toEqual([78]);
    page.close();

    // And with none kept.
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
    ({ page, source } = start());
    await hello(source);
    await pick();
    source.emit('scope', { scope: scopeOf(2) });
    await rendered();
    await flush();
    await hello(source, 2);
    await flush();
    expect(historyTab()?.getAttribute('aria-selected')).toBe('true');
    page.close();
  });

  it("follows the open work item's ticket, and offers no History where the row offers none or no work item is open", async () => {
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    const { page, source } = start();

    await hello(source);
    await openTab();
    await flush();
    root.querySelector<HTMLElement>('.history-view [data-action="history-chips"]')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.hist-filters-sheet .hist-chip[data-category="you"]')!.click();
    await rendered();
    expect(histories()).toEqual([77]);
    [...root.querySelectorAll<HTMLElement>('.hist-filters-sheet .dialog-foot button')].find((one) => one.textContent?.trim() === 'Done')!.click();
    await rendered();
    const filtersLabel = () => root.querySelector('.history-view [data-action="history-chips"]')?.getAttribute('aria-label');

    // Another work item's conversation opens on its own tabs, History closed; History chosen there reads that work item's ticket, at Loading… first.
    await openItem(source, 2);
    expect(historyTab()).toBeNull();
    await openTab();
    expect(root.querySelector('.history-view > .hist-empty')?.textContent).toBe('Loading…');
    await flush();
    expect(histories()).toEqual([77, 78]);
    expect(filtersLabel()).toBe('Filters');

    // Back on the first, the strip opens on the conversation. History chosen, its chips are as the operator set them.
    await openItem(source, 1);
    expect(historyTab()?.getAttribute('aria-selected')).toBe('false');
    historyTab()!.click();
    await rendered();
    await flush();
    expect(histories()).toEqual([77, 78, 77]);
    expect(filtersLabel()).toBe('Filters, 1 hidden');

    // A work item whose row offers no ticket History has the menu item all the same, its tab showing its head, the state and why, and reads nothing.
    await openItem(source, 3);
    await openTab();
    expect(root.querySelector('.history-view h1')?.textContent).toBe('Item 3');
    expect(root.querySelector('.history-view .hist-empty')?.textContent).toBe('No History: this work item has no ticket.');
    expect(root.querySelector('.history-view .hist-toolbar')).toBeNull();

    // A pool ticket's menu has no History, since it has no work item whose tab would show it.
    act(() => void root.querySelector<HTMLElement>('[data-action="open-pool"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    await rendered();
    expect(root.querySelector('.row-menu .menu-row')).not.toBeNull();
    expect(root.querySelector('.row-menu [data-action="row-history"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    await rendered();
    expect(histories()).toEqual([77, 78, 77]);
    page.close();
  });

  it("opens a History link's file in a file tab, its session in the conversation and its folder with Open in VS Code", async () => {
    vi.useFakeTimers();
    const links = [
      { label: 'Draft', icon: 'file', title: 'D:/w/draft.md', open: { type: 'openUrl', url: 'D:/w/draft.md' } },
      { label: 'Show session', icon: 'terminal', title: 'Session s0', open: { type: 'open', sessionId: 's0', session: 's0', workItemId: 1 } },
      { label: 'Open', icon: 'folder-opened', title: 'D:/w', open: { type: 'openFolder', path: 'D:/w' } },
    ];
    const withLinks = view({ sections: [{ ...view().sections[0]!, entries: [entry('l', T0, { links })] }] });

    answers['/page-history'] = { status: 200, body: { view: withLinks, categories: CATEGORIES } };
    answers['/select'] = { status: 200, body: { scopeGen: 2 } };
    answers[`path=${encodeURIComponent('D:/w/draft.md')}`] = { status: 200, body: { path: 'D:/w/draft.md', name: 'draft.md', kind: 'markdown', contents: '# Draft', tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 } };
    const { page, source } = start();

    await hello(source);
    await openTab();
    await flush();
    expect(root.querySelector('[data-entry="l"] [data-action="history-session"]')?.textContent).toBe('Show session');
    root.querySelector<HTMLElement>('[data-entry="l"] [data-action="history-file"]')!.click();
    await rendered();
    await flush();
    expect(posts.some((one) => one.url.startsWith('/v1/conversation/local-file?') && one.url.includes(encodeURIComponent('D:/w/draft.md')))).toBe(true);

    historyTab()!.click();
    await rendered();
    await flush();
    root.querySelector<HTMLElement>('[data-entry="l"] [data-action="history-session"]')!.click();
    await rendered();
    await flush();
    expect(posts.filter((one) => one.url === '/v1/conversation/select').at(-1)?.body).toMatchObject({ workItemId: 1, sessionId: 's0' });

    let opened!: () => void;

    answers['/row-command'] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (opened = done)) };
    await expectWorking(root, '[data-entry="l"] [data-action="history-folder"]');
    opened();
    await rendered();
    await flush();
    expect(root.querySelector('[data-action="history-folder"]')!.ariaBusy).toBeNull();
    expect(posts.filter((one) => one.url === '/v1/conversation/row-command').at(-1)?.body).toEqual({ pageKey: expect.any(String) as string, scopeGen: expect.any(Number) as number, opId: expect.any(String) as string, workItemId: 1 });
    expect(root.querySelector('.toast .codicon-check')?.nextElementSibling?.textContent).toMatch(/^Open in VS Code · /);
    page.close();
  });

  it("shows a History folder link as text on a paired device's page", async () => {
    vi.useFakeTimers();
    const links = [{ label: 'Open', icon: 'folder-opened', title: 'D:/w', open: { type: 'openFolder', path: 'D:/w' } }];
    const withLinks = view({ sections: [{ ...view().sections[0]!, entries: [entry('l', T0, { links })] }] });

    answers['/page-history'] = { status: 200, body: { view: withLinks, categories: CATEGORIES } };
    answers['/select'] = { status: 200, body: { scopeGen: 2 } };
    const { page, source } = start({ local: false });

    await hello(source);
    await openTab();
    await flush();
    expect(root.querySelector('[data-entry="l"] .hist-link.off')?.textContent).toBe('Open');
    expect(root.querySelector('[data-action="history-folder"]')).toBeNull();
    page.close();
  });

  // A page per case, each its own test, as a page start costs several times as much on a busy machine.
  it.each([
    { enabled: true, hosted: true, where: "in a link tab where the extension's host shows them" },
    { enabled: false, hosted: true, where: 'in a browser tab where the link tabs are off' },
    { enabled: true, hosted: false, where: "in a browser tab without the extension's host" },
  ])('opens a History web link as a conversation link opens: $where', async ({ enabled, hosted }) => {
    vi.useFakeTimers();
    const url = 'https://forum.example.com/t/5';
    const web = { label: 'Forum thread', icon: 'link-external', title: url, open: { type: 'openUrl', url } };

    answers['/page-history'] = { status: 200, body: { view: view({ links: [web] }), categories: CATEGORIES } };

    const embedded = enabled && hosted;

    if (hosted) vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    // The extension embeds links, but does not open them in its tab group.
    const { page, source } = start({ extensionInstallable: () => true, toExtension: async (_id, message) => (message['type'] === 'links' ? null : { ok: true }) });

    source.emit('hello', { key: 'pk', groups: groups(rows), scope: scopeOf(1), sessions: [], items: [], more: false, status: null, artifacts: [], settings: { iframeBrowser: enabled } });
    await rendered();
    await flush();
    await openTab();
    await flush();
    root.querySelector<HTMLElement>('.hist-head-links [data-action="history-open"]')!.click();
    await rendered();
    await flush();
    const tab = root.querySelector<HTMLElement>('[data-action="iframe-open"][aria-selected="true"]');

    if (embedded) {
      // Its tab is named by the History link's label.
      expect(tab?.dataset['url']).toBe(url);
      expect(tab?.textContent).toBe('Forum thread');
      expect(opened).toEqual([]);
    } else {
      expect(tab).toBeNull();
      expect(opened).toEqual([url]);
    }

    page.close();
  });

  it("puts History in a phone's one tab strip after Conversation and Changes, selected once the menu opens it", async () => {
    vi.stubGlobal('innerWidth', 390);
    vi.useFakeTimers();
    answers['/page-history'] = { status: 200, body: { view: view(), categories: CATEGORIES } };
    const { page, source } = start();

    await hello(source);
    expect(document.documentElement.classList.contains('phone')).toBe(true);
    const tabs = () => [...root.querySelectorAll('#head .tabs > .tab')].map((one) => one.textContent);

    expect(tabs()).toEqual(['Agent', 'Changes', 'Files']);
    await openTab();
    expect(tabs()).toEqual(['Agent', 'Changes', 'Files', 'History']);
    expect(historyTab()?.getAttribute('aria-selected')).toBe('true');
    await flush();
    expect(root.querySelector('#panel.history-pane .history-view h1')?.textContent).toBe('Inbox <badge>');
    page.close();
  });
});

