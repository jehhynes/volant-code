// The session dropdown's subagents: one level at a time, any depth at one indent, the recent ones before a fold, counts, a row that selects and a
// chevron that opens a level, and the shown one marked by its background rather than a check.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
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

function drawn(menu: SubagentMenu | null = { lists: LISTS, shown: null }) {
  const host = document.createElement('div');
  const actions = {
    back: () => {},
    open: vi.fn(),
    openSession: vi.fn(),
    newSession: () => {},
    readSubagents: vi.fn(),
    openSubagent: vi.fn(),
  } satisfies HeaderActions;
  const state: HeaderShown = { header: { notices: [], sources: [], repos: [], schedules: [], autoStart: true, harnesses: HARNESSES }, scope: { ...scope, workItem, sessionId: 's1' }, session: session({ id: 's1', harness: 'claude', state: 'running' }), ...(menu === null ? {} : { subagents: menu }) };

  document.body.append(host);
  render(inertControls(h(HeaderActionsContext.Provider, { value: actions }, renderHeader(state, NOW))), host);

  const open = () => act(() => host.querySelector<HTMLElement>('button.picker')!.click());
  const rows = () => [...host.querySelectorAll<HTMLElement>('.conversation-menu li > .menu-row:first-child')].map((one) => one.querySelector('.title-text, .crumbs')?.textContent);
  const press = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());

  return { host, actions, open, rows, press, menu: () => host.querySelector('.conversation-menu') };
}

describe("the session dropdown's subagents", () => {
  it('lists the sessions, each first-level subagent under its session, the recent before one fold, and reads the lists as it opens', () => {
    const t = drawn();

    t.open();
    expect(t.actions.readSubagents).toHaveBeenCalledOnce();
    expect(t.menu()!.classList.contains('levels')).toBe(true);
    expect(t.rows()).toEqual(['Plan it', 'Reviewer', 'a1 agent', '2 finished earlier', 'Earlier', 'New session in this work item…']);
    expect(t.host.querySelector('.sub-failed')!.textContent).toBe('Codex has no rollout of thread t0.');

    // Counts: the session's six, two running; a1's three under it, one running; the child session's one.
    expect([...t.host.querySelectorAll('.sub-count')].map((one) => [one.textContent, one.classList.contains('sub-live')])).toEqual([
      ['2 / 6', true],
      ['1', false],
      ['1 / 3', true],
    ]);

    t.press('[data-action="unfold-subagents"]');
    expect(t.rows()).toEqual(['Plan it', 'Reviewer', 'a1 agent', '2 finished earlier', 'o1 agent', 'o2 agent', 'Earlier', 'New session in this work item…']);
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
    expect([...t.host.querySelectorAll('.sub-row')].map((one) => one.querySelectorAll('.child-tree').length)).toEqual([0, 1]);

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
    // The button names it, over the path to it.
    expect(shown.host.querySelector('button.picker .picker-session')!.textContent).toBe('a2 agent · from Plan it › a1 agent');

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

  it('shows no subagent and reads none where the environment has none to show', () => {
    const t = drawn(null);

    t.open();
    expect(t.menu()!.classList.contains('levels')).toBe(false);
    expect(t.host.querySelector('.sub-row, .sub-count')).toBeNull();
    expect(t.actions.readSubagents).not.toHaveBeenCalled();
  });

  it("says so in the subagent's note while its session waits on the operator, and goes to that session", () => {
    const host = document.createElement('div');
    const actions = { back: vi.fn(), session: vi.fn(), retry: vi.fn() };

    render(renderSubagentNote(session({ title: 'Plan it', waitingFor: 'permission' }), 'a1 agent', actions), host);
    expect(host.querySelector('.session-note-text')!.textContent).toBe('Plan it waits on you.');
    act(() => host.querySelector<HTMLElement>('[data-action="subagent-back"]')!.click());
    expect([actions.session.mock.calls.length, actions.back.mock.calls.length]).toEqual([1, 0]);

    render(renderSubagentNote(session({ title: 'Plan it' }), 'a1 agent', actions), host);
    expect(host.querySelector('[data-action="subagent-back"]')!.textContent).toBe('Back to a1 agent');

    // A read that failed says why, with Retry.
    render(renderSubagentNote(session({ title: 'Plan it' }), 'a1 agent', actions, 'Claude Code has no transcript.'), host);
    expect(host.querySelector('.session-note-text')!.textContent).toBe('Claude Code has no transcript.');
    act(() => host.querySelector<HTMLElement>('[data-action="subagent-retry"]')!.click());
    expect(actions.retry).toHaveBeenCalledOnce();

    // A read that failed while the session waits still says it waits, and goes to that session beside Retry.
    render(renderSubagentNote(session({ title: 'Plan it', waitingFor: 'permission' }), 'a1 agent', actions, 'Claude Code has no transcript.'), host);
    expect(host.querySelector('.session-note-text')!.textContent).toBe('Claude Code has no transcript. Plan it waits on you.');
    expect(host.querySelector('[data-action="subagent-retry"]')).not.toBeNull();
    act(() => host.querySelector<HTMLElement>('[data-action="subagent-back"]')!.click());
    expect([actions.session.mock.calls.length, actions.back.mock.calls.length]).toEqual([2, 0]);
  });
});
