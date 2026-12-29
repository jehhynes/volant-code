// A subagent on the whole page: chosen from the session dropdown, shown read-only in its session's place with the note in the composer's,
// marking nothing seen, and the background row opening the dropdown.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION_TOOL_CALLS } from '@volant/shared/routes/conversationRoutes';
import { SUBAGENT_CONVERSATION, SUBAGENTS } from '@volant/shared/routes/subagentRoutes';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { FakeSource, HARNESSES, listGroup, listRow, message, reply, scope, serverAnswer, session } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { FakeDictation, importFakeDictation } from './fakeDictation.js';

const subagent = { id: 'a1', label: 'Explore agent', task: 'Map the header', parent: null, startedAt: 9_000, state: 'running' as const };

describe('a subagent on the page', () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('shows read-only in its session’s place, the note in the composer’s, marks nothing seen, and goes back to its session', async () => {
    const root = document.createElement('div');
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      const body = init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>);

      posts.push({ url, body });

      const answer = url.endsWith(SUBAGENTS.path)
        ? { subagents: body['of'] === 's' ? [subagent] : [] }
        : url.endsWith(SUBAGENT_CONVERSATION.path)
          ? { subagent, cursor: 'r1:1', from: 0, reset: true, entries: [{ role: 'user', text: 'Map the header.' }, { role: 'tool', text: 'Read: header.tsx' }, { role: 'assistant', text: 'The dropdown is in header.tsx.' }] }
          : serverAnswer(url, init);

      return { status: 200, ok: true, json: async () => answer, text: async () => '' } as unknown as Response;
    });

    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });
    const source = FakeSource.last!;
    const posted = (path: string) => posts.filter((one) => one.url.endsWith(path));

    source.emit('hello', {
      key: 'pk',
      groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])],
      scope,
      sessions: [session({ harness: 'claude', state: 'running', background: { agents: 1, shells: 0, other: 0 } })],
      items: [message('m1', 1), reply('r1', 2, { unread: true })],
      more: false,
      state: null,
      artifacts: [],
      unread: 1,
      header: { notices: [], sources: [], repos: [], autoStart: true, harnesses: HARNESSES },
    });
    await rendered();

    // The background row's words open the dropdown, which reads the session's subagents.
    root.querySelector<HTMLButtonElement>('[data-action="show-subagents"]')!.click();
    await rendered();
    await rendered();
    expect(posted(SUBAGENTS.path).map((one) => one.body['of'])).toEqual(['s']);
    expect(root.querySelector('.conversation-menu [data-subagent="a1"]')).not.toBeNull();

    const seenBefore = posted('/seen').length;

    root.querySelector<HTMLButtonElement>('.conversation-menu [data-subagent="a1"]')!.click();
    await rendered();
    await rendered();

    expect(posted(SUBAGENT_CONVERSATION.path).map((one) => one.body)).toEqual([expect.objectContaining({ of: 's', id: 'a1', after: null, workItemId: 1 })]);
    expect(root.classList.contains('subagent-shown')).toBe(true);
    expect(root.querySelector('.subagent-note')!.textContent).toBe('Back to parent session');
    expect([...root.querySelectorAll('#panel .live-calls summary, #panel .reply .body')].map((one) => one.textContent?.trim())).toEqual(['Start · 1 tool call', 'The dropdown is in header.tsx.']);

    // Its calls come from the entries it was sent, not from the session's record.
    const line = root.querySelector<HTMLDetailsElement>('#panel .live-calls details')!;

    line.open = true;
    line.dispatchEvent(new Event('toggle'));
    await rendered();
    expect([...line.querySelectorAll('.call')].map((one) => one.textContent)).toEqual(['Read header.tsx']);
    expect(posted(CONVERSATION_TOOL_CALLS.path)).toEqual([]);
    expect(root.querySelector('button.picker .picker-detail')!.textContent).toBe('Subagent · Map the header');
    expect(root.querySelector('#panel .question-card, #panel .request')).toBeNull();
    expect(posted('/seen').length).toBe(seenBefore);

    root.querySelector<HTMLButtonElement>('[data-action="subagent-back"]')!.click();
    await rendered();
    expect(root.classList.contains('subagent-shown')).toBe(false);
    expect(root.querySelector('.subagent-note')).toBeNull();

    const reshow = async () => {
      root.querySelector<HTMLButtonElement>('button.picker')!.click();
      await rendered();
      await rendered();
      root.querySelector<HTMLButtonElement>('.conversation-menu [data-subagent="a1"]')!.click();
      await rendered();
      await rendered();
      expect(root.classList.contains('subagent-shown')).toBe(true);
    };

    // Choosing its own session in the dropdown shows the session.
    await reshow();
    root.querySelector<HTMLButtonElement>('button.picker')!.click();
    await rendered();
    root.querySelector<HTMLButtonElement>('.conversation-menu [data-action="select"]')!.click();
    await rendered();
    expect(root.classList.contains('subagent-shown')).toBe(false);

    // New session in this work item… shows its draft, not the subagent.
    await reshow();
    root.querySelector<HTMLButtonElement>('button.picker')!.click();
    await rendered();
    root.querySelector<HTMLButtonElement>('.conversation-menu [data-action="new-conversation"]')!.click();
    await rendered();
    expect(root.classList.contains('subagent-shown')).toBe(false);
    page.close();
  });

  it("gives its place to the list header's New session and a pool ticket's start draft, whose composer takes messages", async () => {
    const root = document.createElement('div');
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      const body = init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>);
      const answer = url.endsWith(SUBAGENTS.path)
        ? { subagents: body['of'] === 's' ? [subagent] : [] }
        : url.endsWith(SUBAGENT_CONVERSATION.path)
          ? { subagent, cursor: 'r1:1', from: 0, reset: true, entries: [{ role: 'assistant', text: 'Working.' }] }
          : serverAnswer(url, init);

      return { status: 200, ok: true, json: async () => answer, text: async () => '' } as unknown as Response;
    });

    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });
    const actions = [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }];
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'gh 9', url: 'https://github.com/o/r/issues/9', actions, main: 'Start', playbook: 'dev:fix', playbooks: ['dev:fix'] });

    FakeSource.last!.emit('hello', {
      key: 'pk',
      groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })]), listGroup('unstarted', [pool])],
      scope,
      sessions: [session({ harness: 'claude', state: 'running' })],
      items: [],
      more: false,
      state: null,
      artifacts: [],
      header: { notices: [], sources: [], repos: [], autoStart: true, harnesses: HARNESSES },
    });
    await rendered();

    const showSubagent = async () => {
      root.querySelector<HTMLElement>('#list .row[data-work-item="1"]')?.click();
      await rendered();
      root.querySelector<HTMLButtonElement>('button.picker')!.click();
      await rendered();
      await rendered();
      root.querySelector<HTMLButtonElement>('.conversation-menu [data-subagent="a1"]')!.click();
      await rendered();
      await rendered();
      expect(root.classList.contains('subagent-shown')).toBe(true);
    };
    const takesMessages = () => !root.classList.contains('subagent-shown') && root.querySelector('.subagent-note') === null && root.querySelector<HTMLTextAreaElement>('#composer textarea')?.disabled === false;

    await showSubagent();
    root.querySelector<HTMLButtonElement>('[data-action="list-new-session"]')!.click();
    await rendered();
    expect(takesMessages()).toBe(true);

    await showSubagent();
    root.querySelector<HTMLElement>('#list [data-action="open-pool"][data-row="ticket:9"]')!.click();
    await rendered();
    await rendered();
    expect(root.querySelector('.pool-head .title')?.textContent).toBe('Pool ticket');
    expect(takesMessages()).toBe(true);
    page.close();
  });

  it('starts no dictation from the hold-to-talk key and sends no hidden draft with Enter while a subagent shows', async () => {
    FakeDictation.on = true;
    FakeDictation.made = [];

    const root = document.createElement('div');
    const posts: string[] = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push(url);

      const answer = url.endsWith(SUBAGENTS.path)
        ? { subagents: [subagent] }
        : url.endsWith(SUBAGENT_CONVERSATION.path)
          ? { subagent, cursor: 'r1:0', from: 0, reset: true, entries: [] }
          : serverAnswer(url, init);

      return { status: 200, ok: true, json: async () => answer, text: async () => '' } as unknown as Response;
    });

    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });
    const hold = () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true }));
    };

    FakeSource.last!.emit('hello', {
      key: 'pk',
      groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])],
      scope,
      sessions: [session({ harness: 'claude', state: 'idle' })],
      items: [],
      more: false,
      state: null,
      artifacts: [],
      settings: { holdToTalk: true, holdToTalkKey: 'Ctrl+Space' },
      header: { notices: [], sources: [], repos: [], autoStart: true, harnesses: HARNESSES },
    });
    await rendered();

    // The parent's draft, which the subagent's view hides.
    const box = root.querySelector<HTMLTextAreaElement>('.composer textarea')!;

    box.value = 'not for the subagent';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();

    root.querySelector<HTMLButtonElement>('button.picker')!.click();
    await rendered();
    await rendered();
    root.querySelector<HTMLButtonElement>('.conversation-menu [data-subagent="a1"]')!.click();
    await rendered();
    await rendered();
    expect(root.classList.contains('subagent-shown')).toBe(true);

    hold();
    await rendered();
    expect(FakeDictation.made).toHaveLength(0);

    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await rendered();
    expect(posts.filter((url) => url.endsWith('/send'))).toEqual([]);

    // Its session shown again: the key starts dictation as before.
    root.querySelector<HTMLButtonElement>('[data-action="subagent-back"]')!.click();
    await rendered();
    hold();
    await rendered();
    expect(FakeDictation.made.length).toBeGreaterThan(0);

    page.close();
    FakeDictation.on = false;
  });
});
