import { describe, expect, it } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { HeaderActionsContext, nestedRows, renderHeader } from '../header.js';
import type { HeaderActions } from '../header.js';
import { EARLIER_NOTES, renderEndedNote } from '../composer.js';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { inertControls } from '../../test/html.js';
import { HARNESSES, scope, session } from '../../test/pageFixtures.js';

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
  const drawn = (calls: string[]): HTMLElement => {
    const host = document.createElement('div');
    const actions: HeaderActions = { back: () => {}, open: (id) => void calls.push(`open ${id}`), openSession: (id, sessionId) => void calls.push(`openSession ${id} ${sessionId}`), newSession: () => {} };

    render(inertControls(h(HeaderActionsContext.Provider, { value: actions }, renderHeader(shown, 0))), host);
    return host;
  };

  it("marks the child's harness mark and names its parent under the title, with no link beside the dropdown", () => {
    const host = drawn([]);
    const button = host.querySelector('button.picker')!;

    expect(button.querySelector('.picker-session')!.textContent).toBe('Finder · from Claude s1');
    expect(button.querySelector('.harness.child-marked')!.getAttribute('data-tip')).toBe('Child session, started by Claude s1');
    expect(button.querySelector('.child-badge')!.className).toBe('codicon codicon-type-hierarchy-sub child-badge');
    expect(host.querySelector('[data-action="open-parent"]')).toBeNull();
    render(null, host);
  });

  it('leads every child row with the child tree mark, naming the parent in its title, and goes back to the parent from its row', () => {
    const calls: string[] = [];
    const host = drawn(calls);

    act(() => host.querySelector<HTMLElement>('button.picker')!.click());
    expect([...host.querySelectorAll('.conversation-menu .conversation-row')].map((row) => [row.getAttribute('data-session'), row.querySelector('.child-tree') !== null, row.querySelector('.child-marked') !== null])).toEqual([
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

