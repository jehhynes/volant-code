import { describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { t } from '../../language/pageTexts.js';
import { HeaderActionsContext, nestedRows, renderHeader } from '../header.js';
import type { HeaderActions } from '../header.js';
import { EARLIER_NOTES, renderSessionNote } from '../composer.js';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { inertControls } from '../../test/html.js';
import { HARNESSES, listRow, scope, session } from '../../test/pageFixtures.js';

const row = (sessionId: string, parentId?: string) => ({ sessionId, title: sessionId, state: 'idle' as const, startedAt: 0, ...(parentId === undefined ? {} : { parentId }) });

describe("the header dropdown's session rows", () => {
  it("lists the current session's children first, then each earlier session with its own children, and a child whose parent is not listed last", () => {
    const rows = [row('c2', 's1'), row('s0'), row('c1', 's3'), row('c0', 's0'), row('c9', 'gone')];

    expect(nestedRows('s3', rows).map((one) => one.sessionId)).toEqual(['c1', 's0', 'c0', 'c2', 'c9']);
  });
});

describe("a child session's header", () => {
  const header = { notices: [], sources: [], repos: [], autoStart: true, harnesses: HARNESSES };
  const workItem = {
    ...scope.workItem,
    sessionId: 's1',
    harness: 'claude',
    sessionTitle: 'Review PR 512',
    sessions: [
      { sessionId: 'c1', title: 'Finder', state: 'running' as const, startedAt: 0, harness: 'codex', parentId: 's1', parentName: 'Claude s1' },
      { sessionId: 'c2', title: 'Codex c2', state: 'idle' as const, startedAt: 0, harness: 'codex', parentId: 's0', parentName: 'Claude s0' },
      { sessionId: 's0', title: 'Plan', state: 'ended' as const, startedAt: 0, harness: 'claude' },
    ],
  };
  const shown = { header, scope: { ...scope, workItem, sessionId: 'c1', earlier: true as const }, session: session({ id: 'c1', harness: 'codex', parent: { id: 's1', name: 'Claude s1' } }) };
  const drawn = (calls: string[], state: Parameters<typeof renderHeader>[0] = shown, drafting = false): HTMLElement => {
    const host = document.createElement('div');
    const actions: HeaderActions = { back: () => {}, open: (id) => void calls.push(`open ${id}`), openSession: (id, sessionId) => void calls.push(`openSession ${id} ${sessionId}`), newSession: () => {} };

    render(inertControls(h(HeaderActionsContext.Provider, { value: actions }, renderHeader(state, 0, drafting))), host);
    return host;
  };
  /** The button's two lines and its tooltip. */
  const button = (host: HTMLElement) => [host.querySelector('button.picker .title')!.textContent, host.querySelector('button.picker .picker-detail')!.textContent, host.querySelector('button.picker')!.getAttribute('data-tip')];

  it("shows on the button what the shown session's row does, its parent and the work item in the tooltip, and the work item's title for a draft", () => {
    // The work item has a tile, which the button leaves to the list.
    const row = listRow(1, { tile: { icon: null, letter: 'F', color: 'teal' } });
    const child = drawn([], { ...shown, row });

    expect(button(child)).toEqual(['Finder', 'Child · Idle', 'Finder · Child session of Review PR 512 · Fix it']);
    expect(child.querySelector('button.picker .session-ring')!.getAttribute('aria-label')).toMatch(/^Codex · /);
    expect(child.querySelector('button.picker .work-tile')).toBeNull();
    act(() => child.querySelector<HTMLElement>('button.picker')!.click());
    expect([...child.querySelectorAll('.conversation-row[aria-checked="true"] .row-text > *')].map((line) => line.textContent)).toEqual(['Finder', 'Child · Idle']);
    render(null, child);

    const { earlier: _earlier, ...current } = shown.scope;
    const parent = drawn([], { ...shown, row, scope: { ...current, sessionId: 's1' }, session: session({ id: 's1', harness: 'claude' }) });

    expect(button(parent)).toEqual(['Review PR 512', 'Idle', 'Review PR 512 · Fix it']);
    render(null, parent);

    const draft = drawn([], { ...shown, row }, true);

    expect(button(draft)).toEqual(['Fix it', 'New session', 'Fix it']);
    render(null, draft);
  });

  it('hangs every child row from the connector line and goes back to the parent from its row', () => {
    const calls: string[] = [];
    const host = drawn(calls);

    act(() => host.querySelector<HTMLElement>('button.picker')!.click());
    expect([...host.querySelectorAll('.conversation-menu .conversation-row')].map((row) => [row.getAttribute('data-session'), row.parentElement!.classList.contains('child'), row.querySelector('.child-mark') !== null])).toEqual([
      [null, false, false],
      ['c1', true, false],
      ['s0', false, false],
      ['c2', true, false],
    ]);
    // The current parent's row shows the current session; an earlier parent's row shows that session.
    act(() => host.querySelector<HTMLElement>('.conversation-menu [data-action="select"]')!.click());
    act(() => host.querySelector<HTMLElement>('button.picker')!.click());
    act(() => host.querySelector<HTMLElement>('.conversation-menu [data-session="s0"]')!.click());
    expect(calls).toEqual(['open 1', 'openSession 1 s0']);
    render(null, host);
  });
});

describe("a child session's composer", () => {
  it('shows no earlier-session note for a child, and asks for a message to the child', () => {
    const actions = { showCurrent: () => {}, stop: () => {} };

    expect(renderSessionNote({ id: 'c1', state: 'idle', earlier: 'child', conversation: 'full' } as unknown as SessionView, actions, 2)).toBeNull();
    expect(t(EARLIER_NOTES.child[1]!)).toBe('Message the child session…');
  });
});

