import { describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { HeaderActionsContext, nestedRows, renderHeader } from '../header.js';
import type { HeaderActions } from '../header.js';
import { EARLIER_NOTES, renderEndedNote } from '../composer.js';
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
  const header = { notices: [], sources: [], repos: [], schedules: [], autoStart: true, harnesses: HARNESSES };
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
  /** The work item's row with its tile, as the list sends it. */
  const tiled = (tile: { icon: Array<[string, Record<string, string>]> | null; letter: string | null; color: 'teal' }) => ({ row: listRow(1, { tile }) });
  /** The button's marks before its text: the classes of what stands between the state codicon and `.picker-text`. */
  const drafted = (tile: Parameters<typeof tiled>[0]): HTMLElement => drawn([], { ...shown, ...tiled(tile) }, true);
  const beforeText = (host: HTMLElement): string[] => {
    const button = host.querySelector('button.picker')!;
    const items = [...button.children];

    return items.slice(1, items.indexOf(button.querySelector('.picker-text')!)).filter((one) => !one.classList.contains('harness')).map((one) => one.className);
  };

  it('shows the child mark on gray in the work item tile\'s place, naming its parent, and leaves the harness mark whole', () => {
    const host = drawn([]);
    const button = host.querySelector('button.picker')!;
    const tile = button.querySelector('.child-tile')!;

    expect(button.querySelector('.picker-session')!.textContent).toBe('Finder · from Claude s1');
    expect(tile.className).toBe('work-tile tile-gray header-tile child-tile');
    expect([tile.getAttribute('role'), tile.getAttribute('aria-label'), tile.getAttribute('data-tip')]).toEqual(['img', 'Child session, started by Claude s1', 'Child session, started by Claude s1']);
    expect(tile.querySelector('.child-mark svg')).not.toBeNull();
    expect(beforeText(host)).toEqual(['work-tile tile-gray header-tile child-tile']);
    // The harness mark has no badge and keeps its own name.
    expect(button.querySelector('.harness')!.getAttribute('aria-label')).toBe('Codex');
    expect(button.querySelector('.harness .child-mark, .child-badge, .child-marked')).toBeNull();
    expect(host.querySelector('[data-action="open-parent"]')).toBeNull();
    render(null, host);
  });

  it("shows the child's tile in place of the work item's icon or letter tile, and the parent shows the work item's tile again", () => {
    for (const tile of [{ icon: [['circle', { cx: '12', cy: '12', r: '4' }]] as Array<[string, Record<string, string>]>, letter: null, color: 'teal' as const }, { icon: null, letter: 'F', color: 'teal' as const }]) {
      const child = drawn([], { ...shown, ...tiled(tile) });

      expect(beforeText(child)).toEqual(['work-tile tile-gray header-tile child-tile']);
      render(null, child);

      const { earlier: _earlier, ...current } = shown.scope;
      const parent = drawn([], { ...shown, ...tiled(tile), scope: { ...current, sessionId: 's1' }, session: session({ id: 's1', harness: 'claude' }) });

      expect(beforeText(parent)).toEqual(['work-tile tile-teal header-tile']);
      render(null, parent);
      // A draft in the work item shows the work item's tile.
      const draft = drafted(tile);

      expect(beforeText(draft)).toEqual(['work-tile tile-teal header-tile']);
      render(null, draft);
    }
  });

  it('leads every child row with the child tree mark, naming the parent in its title, and goes back to the parent from its row', () => {
    const calls: string[] = [];
    const host = drawn(calls);

    act(() => host.querySelector<HTMLElement>('button.picker')!.click());
    expect([...host.querySelectorAll('.conversation-menu .conversation-row')].map((row) => [row.getAttribute('data-session'), row.querySelector('.child-tree.child-mark') !== null, row.querySelector('.child-tile') !== null])).toEqual([
      [null, false, false],
      ['c1', true, false],
      ['s0', false, false],
      ['c2', true, false],
    ]);
    expect(host.querySelector('.conversation-menu [data-session="c2"]')?.outerHTML).toContain('child of Claude s0');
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
    const actions = { resume: () => {}, showCurrent: () => {}, stop: () => {} };

    expect(renderEndedNote({ id: 'c1', state: 'idle', earlier: 'child', conversation: 'full' } as unknown as SessionView, false, actions, 2)).toBeNull();
    expect(EARLIER_NOTES.child[1]).toBe('Message the child session…');
  });
});

