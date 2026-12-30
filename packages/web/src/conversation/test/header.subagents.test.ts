// The session dropdown's subagents: one level at a time, any depth at one indent, the recent ones before a fold, counts, a row that selects and a
// chevron that opens a level, and the shown one marked by its background rather than a check.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import type { SessionEntry, WorkItemEntry } from '@volant/shared/routes/selectionRoutes';
import type { SubagentView } from '@volant/shared/routes/subagentRoutes';
import { HeaderActionsContext, renderHeader } from '../header.js';
import { renderSubagentNote } from '../composer.js';
import type { HeaderActions, HeaderShown, SubagentMenu } from '../header.js';
import type { SubagentList } from '../subagents.js';
import { inertControls } from '../../test/html.js';
import { HARNESSES, scope, session } from '../../test/pageFixtures.js';
import { stylesheet } from '../../test/css.js';

const NOW = 100 * 60_000;
const sub = (id: string, patch: Partial<SubagentView> = {}): SubagentView => ({ id, label: `${id} agent`, task: `task ${id}`, parent: null, startedAt: NOW - 60_000, state: 'finished', ...patch });
/** s: a1 running with a2 under it, a2 with a3, a3 with a4; two old finished at the top. c1, a child session, with k1. */
const LISTS: ReadonlyMap<string, SubagentList> = new Map<string, SubagentList>([
  [
    's1',
    {
      state: 'ready',
      subagents: [
        sub('a1', { state: 'running' }),
        sub('a2', { parent: 'a1', state: 'running' }),
        sub('a3', { parent: 'a2' }),
        sub('a4', { parent: 'a3' }),
        sub('o1', { startedAt: NOW - 40 * 60_000 }),
        sub('o2', { startedAt: NOW - 50 * 60_000 }),
      ],
    },
  ],
  ['c1', { state: 'ready', subagents: [sub('k1')] }],
  ['s0', { state: 'failed', error: 'Codex has no rollout of thread t0.' }],
]);
const workItem = {
  ...scope.workItem,
  sessionId: 's1',
  harness: 'claude',
  sessionTitle: 'Plan it',
  sessions: [
    { sessionId: 'c1', title: 'Reviewer', state: 'idle' as const, startedAt: 0, harness: 'codex', parentId: 's1', parentName: 'Claude s1' },
    { sessionId: 's0', title: 'Earlier', state: 'ended' as const, startedAt: 0, harness: 'codex' },
  ],
};

function drawn(menu: SubagentMenu | null = { lists: LISTS, shown: null }, entry: Partial<WorkItemEntry> = workItem) {
  const host = document.createElement('div');
  const actions = {
    back: () => {},
    open: vi.fn(),
    openSession: vi.fn(),
    newSession: () => {},
    readSubagents: vi.fn(),
    openSubagent: vi.fn(),
  } satisfies HeaderActions;
  const state: HeaderShown = { header: { notices: [], sources: [], repos: [], autoStart: true, harnesses: HARNESSES }, scope: { ...scope, workItem: { ...scope.workItem!, ...entry }, sessionId: 's1' }, session: session({ id: 's1', harness: 'claude', state: 'running' }), ...(menu === null ? {} : { subagents: menu }) };

  document.body.append(host);
  render(inertControls(h(HeaderActionsContext.Provider, { value: actions }, renderHeader(state, NOW))), host);

  const open = () => act(() => host.querySelector<HTMLElement>('button.picker')!.click());
  const rows = () => [...host.querySelectorAll<HTMLElement>('.conversation-menu li > .menu-row:first-child')].map((one) => one.querySelector('.title-text, .crumbs')?.textContent);
  /** Each session's and subagent's mark by its accessible name, with its ring. */
  const marks = () => [...host.querySelectorAll<HTMLElement>('.conversation-menu .session-ring')].map((one) => [one.getAttribute('aria-label'), one.className.split(' ')[1]]);
  const press = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());

  /** The button's two lines and its tooltip. */
  const button = () => [host.querySelector('button.picker .title')!.textContent, host.querySelector('button.picker .picker-detail')!.textContent, host.querySelector('button.picker')!.getAttribute('data-tip')];

  return { host, actions, open, rows, marks, button, press, menu: () => host.querySelector('.conversation-menu') };
}

describe("the session dropdown's subagents", () => {
  it('lists the sessions, each first-level subagent under its session, the recent before one fold, and reads the lists as it opens', () => {
    const t = drawn();

    t.open();
    expect(t.actions.readSubagents).toHaveBeenCalledOnce();
    expect(t.menu()!.classList.contains('levels')).toBe(true);
    expect(t.rows()).toEqual(['Plan it', 'Reviewer', 'a1 agent', 'Show 2 earlier subagents', 'Earlier', 'New session in this work item…']);
    expect(t.host.querySelector('.sub-failed')!.textContent).toBe('Codex has no rollout of thread t0.');

    // Counts: the session's six, two running; a1's three under it, one running; the child session's one.
    expect([...t.host.querySelectorAll('.sub-count')].map((one) => [one.textContent, one.classList.contains('sub-live')])).toEqual([
      ['2 of 6 running', true],
      ['1 subagent', false],
      ['1 of 3 running', true],
    ]);
    // A subagent's row says it is one, before its task; a session's does not.
    expect([...t.host.querySelectorAll('.row-text > .row-note')].map((one) => one.textContent)).toEqual(['Working', 'Child · Idle', 'Subagent · task a1', 'Ended']);
    // Each row's one mark says its harness and state, a subagent's its session's harness.
    expect(t.marks()).toEqual([
      ['Claude · Working', 'ring-working'],
      ['Codex · Idle', 'ring-idle'],
      ['Claude · Working', 'ring-working'],
      ['Codex · Ended', 'ring-over'],
    ]);

    t.press('[data-action="unfold-subagents"]');
    expect(t.rows()).toEqual(['Plan it', 'Reviewer', 'a1 agent', 'Hide 2 earlier subagents', 'o1 agent', 'o2 agent', 'Earlier', 'New session in this work item…']);
  });

  it('lists one earlier subagent, and the earlier ones of an opened level with no recent one, without a fold', () => {
    const old = (id: string) => sub(id, { startedAt: NOW - 40 * 60_000 });
    const t = drawn({ lists: new Map<string, SubagentList>([['s1', { state: 'ready', subagents: [old('o1')] }], ['c1', { state: 'ready', subagents: [old('k1'), old('k2')] }]]), shown: null });

    t.open();
    expect(t.rows()).toEqual(['Plan it', 'Reviewer', 'o1 agent', 'Earlier', 'New session in this work item…']);
    t.press('[data-session="c1"] + .drill-button');
    expect(t.rows()).toEqual(['All sessions', 'Reviewer', 'k1 agent', 'k2 agent', 'New session in this work item…']);
  });

  it('says a work item that never started has no session', () => {
    const { sessionId: _sessionId, harness: _harness, ...unstarted } = workItem;
    const t = drawn(null, { ...unstarted, sessionId: null, sessions: [] });

    t.open();
    expect([...t.host.querySelectorAll('.row-text > .row-note')].map((one) => one.textContent)).toEqual(['No session']);
  });

  it('says a session the page does not show waits on the operator, not on what, and shows a stage in place of the state', () => {
    const child = (sessionId: string, patch: Partial<SessionEntry>): SessionEntry => ({ sessionId, title: sessionId, state: 'waiting', startedAt: 0, harness: 'codex', parentId: 's1', ...patch });
    const t = drawn(null, { ...workItem, sessions: [child('c1', {}), child('c2', { state: 'running', stage: 'fixing tests' })] });

    t.open();
    expect(t.marks().slice(1)).toEqual([['Codex · Waiting for you', 'ring-attention'], ['Codex · Working', 'ring-working']]);
    expect([...t.host.querySelectorAll('.row-text > .row-note')].map((one) => one.textContent)).toEqual(['Working', 'Child · Waiting for you', 'Child · fixing tests']);
  });

  it('opens a level from a chevron without selecting, any depth at one indent, with a back row whose path leaves its middle out', () => {
    const t = drawn();

    t.open();
    t.press('[data-subagent="a1"] + .drill-button');
    expect(t.actions.openSubagent).not.toHaveBeenCalled();
    expect(t.rows()).toEqual(['Plan it', 'a1 agent', 'a2 agent', 'New session in this work item…']);

    t.press('[data-subagent="a2"] + .drill-button');
    t.press('[data-subagent="a3"] + .drill-button');
    expect([...t.host.querySelectorAll('.back-row .crumb')].map((one) => one.textContent)).toEqual(['Plan it', '…', 'a2 agent']);
    expect(t.rows().slice(1)).toEqual(['a3 agent', 'a4 agent', 'New session in this work item…']);
    // The level's own row has no indent; each subagent under it one, whatever its depth.
    expect([...t.host.querySelectorAll('.sub-row')].map((one) => one.parentElement!.classList.contains('child'))).toEqual([false, true]);

    t.press('.back-row');
    expect(t.rows()[1]).toBe('a2 agent');
    t.press('.back-row');
    t.press('.back-row');
    expect(t.rows()[0]).toBe('Plan it');
  });

  it("opens a child session's level from its chevron, its subagents at one indent", () => {
    const t = drawn();

    t.open();
    t.press('[data-session="c1"] + .drill-button');
    expect(t.rows()).toEqual(['All sessions', 'Reviewer', 'k1 agent', 'New session in this work item…']);
  });

  it('selects a subagent from its row and closes, and marks the one shown by its background, with no check', () => {
    const t = drawn();

    t.open();
    t.press('[data-subagent="a1"]');
    expect(t.actions.openSubagent).toHaveBeenCalledWith('s1', 'a1');
    expect(t.menu()).toBeNull();

    const shown = drawn({ lists: LISTS, shown: { sessionId: 's1', id: 'a2', subagent: null } });

    // It opens on the level of the subagent shown, which has its own.
    shown.open();
    expect(shown.rows()[1]).toBe('a2 agent');
    expect([...shown.host.querySelectorAll('[aria-checked="true"]')].map((one) => one.getAttribute('data-subagent'))).toEqual(['a2']);
    expect(shown.host.querySelector('.conversation-menu .codicon-check')).toBeNull();
    // The button shows what its row does, the path to it in the tooltip.
    const row = [...shown.host.querySelectorAll('[aria-checked="true"] .row-text > *')].map((line) => line.textContent);

    expect(row).toEqual(['a2 agent', expect.stringMatching(/^Subagent · /)]);
    expect(shown.button()).toEqual([...row, 'a2 agent · Subagent of Plan it › a1 agent · Fix it']);

    const css = stylesheet(readFileSync(join(import.meta.dirname, '../picker.css'), 'utf8'));

    expect(css).toContain('.conversation-menu .menu-row > .menu-gutter { display: none; }');
    expect(css).toContain('.conversation-menu .menu-row[aria-checked="true"] { background: var(--vc-selected-background); }');
    expect(css).toContain('.menu.conversation-menu.levels { width: min(600px, calc(100vw - 16px)); }');
  });

  it("shows a child session's list that failed under its row", () => {
    const lists = new Map<string, SubagentList>([...LISTS, ['c1', { state: 'failed', error: 'No such subagent.' }]]);
    const t = drawn({ lists, shown: null });

    t.open();
    expect([...t.host.querySelectorAll('.sub-failed')].map((one) => one.textContent)).toEqual(['No such subagent.', 'Codex has no rollout of thread t0.']);
  });

  it('shows an error of several sessions once, above them, and one of a single session under its row', () => {
    const failed = (error: string): SubagentList => ({ state: 'failed', error });
    const items = (lists: [string, SubagentList][]) => {
      const t = drawn({ lists: new Map(lists), shown: null });

      t.open();
      return [...t.host.querySelectorAll('.conversation-menu > li')].map((one) => (one.querySelector('.title-text') ?? one).textContent).filter((text) => text !== '');
    };
    const gone = failed('The server is not reachable. Try again.');

    expect(items([['s1', gone], ['c1', gone], ['s0', gone]])).toEqual(['The server is not reachable. Try again.', 'Plan it', 'Reviewer', 'Earlier', 'New session in this work item…']);
    expect(items([['s1', gone], ['c1', failed('No such subagent.')], ['s0', gone]])).toEqual(['The server is not reachable. Try again.', 'Plan it', 'Reviewer', 'No such subagent.', 'Earlier', 'New session in this work item…']);
  });

  it('shows no subagent and reads none where the environment has none to show', () => {
    const t = drawn(null);

    t.open();
    expect(t.menu()!.classList.contains('levels')).toBe(false);
    expect(t.host.querySelector('.sub-row, .sub-count')).toBeNull();
    expect(t.actions.readSubagents).not.toHaveBeenCalled();
  });

  it("makes the dropdown of a work item's only session as wide as the button until it has a subagent, with the session's stage under its name, else its state", () => {
    const look = (list: SubagentList, stage: { stage?: string } = {}) => {
      const t = drawn({ lists: new Map([['s1', list]]), shown: null }, { ...workItem, sessions: [], ...stage });

      t.open();
      return [t.menu()!.className.split(' ').at(-1), t.host.querySelector('.conversation-row .row-text > .row-note')?.textContent ?? null];
    };

    expect(look({ state: 'ready', subagents: [] })).toEqual(['only', 'Working']);
    expect(look({ state: 'ready', subagents: [] }, { stage: '3/5 fixing tests' })).toEqual(['only', '3/5 fixing tests']);
    expect(look(LISTS.get('s1')!)).toEqual(['levels', 'Working']);
  });

  it("says so in the subagent's note while its session waits on the operator, and goes to that session", () => {
    const host = document.createElement('div');
    const actions = { back: vi.fn(), session: vi.fn(), retry: vi.fn() };

    render(renderSubagentNote(session({ title: 'Plan it', waitingFor: 'permission' }), false, actions), host);
    expect(host.querySelector('.session-note-text')!.textContent).toBe('Plan it is waiting for you.');
    act(() => host.querySelector<HTMLElement>('[data-action="subagent-back"]')!.click());
    expect([actions.session.mock.calls.length, actions.back.mock.calls.length]).toEqual([1, 0]);

    render(renderSubagentNote(session({ title: 'Plan it' }), false, actions), host);
    expect(host.querySelector('[data-action="subagent-back"]')!.textContent).toBe('Back to parent session');
    act(() => host.querySelector<HTMLElement>('[data-action="subagent-back"]')!.click());
    expect(actions.back).toHaveBeenCalledOnce();

    render(renderSubagentNote(session({ title: 'Plan it' }), true, actions), host);
    expect(host.querySelector('[data-action="subagent-back"]')!.textContent).toBe('Back to parent subagent');

    // A read that failed says why, with Retry.
    render(renderSubagentNote(session({ title: 'Plan it' }), false, actions, 'Claude Code has no transcript.'), host);
    expect(host.querySelector('.session-note-text')!.textContent).toBe('Claude Code has no transcript.');
    act(() => host.querySelector<HTMLElement>('[data-action="subagent-retry"]')!.click());
    expect(actions.retry).toHaveBeenCalledOnce();

    // A read that failed while the session waits still says it waits, and goes to that session beside Retry.
    render(renderSubagentNote(session({ title: 'Plan it', waitingFor: 'permission' }), false, actions, 'Claude Code has no transcript.'), host);
    expect(host.querySelector('.session-note-text')!.textContent).toBe('Claude Code has no transcript. Plan it is waiting for you.');
    expect(host.querySelector('[data-action="subagent-retry"]')).not.toBeNull();
    act(() => host.querySelector<HTMLElement>('[data-action="subagent-back"]')!.click());
    expect([actions.session.mock.calls.length, actions.back.mock.calls.length]).toEqual([2, 1]);
  });
});
