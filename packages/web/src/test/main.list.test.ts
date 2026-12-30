import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { rendered } from './rendered.js';
import { artifact, customizeAction, GITHUB_HEADER, resizeTo, customizeForm, FakeSource, listGroup, listRow, mainText, message, pageForm, reply, ROCKET, scope, serverAnswer, session, snoozeForm } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    // The list rows' commands answer as the server's do.
    answers = { '/row-action': { status: 200, body: { done: true } }, '/pool-action': { status: 200, body: { done: true } }, '/row-command': { status: 200, body: { done: true } } };
    installed = false;
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const start = (loadDiagrams: () => Promise<boolean> = async () => false, deps: Partial<Parameters<typeof startPage>[1]> = {}) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed, ...deps });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const click = async (selector: string) => {
  act(() => root.querySelector<HTMLElement>(selector)!.click());
  await rendered();
};
  const hello = async (source: FakeSource, patch: Record<string, unknown> = {}) =>
    {
  source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port? {#port}\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', stale: null }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, header: GITHUB_HEADER, ...patch });
  await rendered();
};

  it('titles the page Volant Code and its environment, without a count of the Blocked on you rows', async () => {
    const { page, source } = start();

    await hello(source, { groups: [listGroup('blocked', [listRow(1), listRow(4)]), listGroup('review', [listRow(5)])] });
    expect(document.title).toBe('Volant Code · This computer');
    page.close();
  });
  it("names on the 127.0.0.1 page the environments its own pairs with in the list's line and the bell, whose Open signs in at the tailnet name", async () => {
    const { page, source } = start();
    const line = () => root.querySelector('.hidden-work');
    const entry = () => root.querySelector<HTMLElement>('.notice-panel .notice[data-id="unreached"]');
    const dismissible = { id: 'orphans:1', class: 'action', text: '1 open session has no work item.', at: 9_000, dismissible: true, action: { kind: 'held', label: 'Review' } };

    await hello(source, { paired: [{ id: 'id-l', address: 'https://liberty.example.ts.net' }], address: 'https://pc.example.ts.net', header: { ...GITHUB_HEADER, notices: [dismissible] } });
    expect(line()?.textContent).toBe('Work items from liberty are not shown. Why?');
    // Counted with the server's notice.
    expect(root.querySelector('.notice-bell')?.getAttribute('aria-label')).toBe('Notices: 2');

    // Why? opens the bell on it, and again while the bell is open, by a real press outside it.
    await click('[data-action="hidden-work-why"]');
    expect([entry()?.querySelector('.notice-text')?.textContent, document.activeElement === entry(), entry()?.querySelector('[data-action="list-notice-dismiss"]') ?? null]).toEqual([
      expect.stringMatching(/^liberty is not reachable from this page at http:\/\/.+, so its work items are not shown\. Open https:\/\/pc\.example\.ts\.net\/page\/ to see the work items\.$/),
      true,
      null,
    ]);
    const panel = root.querySelector('.notice-panel');

    act(() => void root.querySelector('[data-action="hidden-work-why"]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    act(() => root.querySelector<HTMLElement>('[data-action="hidden-work-why"]')!.focus());
    await rendered();
    // Neither the press nor the focus on Why? closes it.
    expect(panel?.isConnected).toBe(true);
    await click('[data-action="hidden-work-why"]');
    expect([root.querySelector('.notice-panel'), document.activeElement === entry()]).toEqual([panel, true]);
    // With the focus on Why?, Escape closes it; so does the focus moving on to anything else.
    act(() => root.querySelector<HTMLElement>('[data-action="hidden-work-why"]')!.focus());
    act(() => void root.querySelector('[data-action="hidden-work-why"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.querySelector('.notice-panel')).toBeNull();
    await click('[data-action="hidden-work-why"]');
    act(() => root.querySelector<HTMLElement>('[data-action="hidden-work-why"]')!.focus());
    act(() => root.querySelector<HTMLElement>('.search-toggle')!.focus());
    await rendered();
    expect(root.querySelector('.notice-panel')).toBeNull();
    await click('[data-action="hidden-work-why"]');
    // Escape gives the focus to the bell.
    act(() => void entry()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect([root.querySelector('.notice-panel'), document.activeElement === root.querySelector('.notice-bell')]).toEqual([null, true]);

    // Dismiss all goes only to the server, and leaves the page's notice.
    answers['/page-notice-dismiss'] = { status: 200, body: { done: true } };
    await click('.notice-bell');
    await click('[data-action="list-notice-dismiss-all"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/page-notice-dismiss')).map((post) => post.body)).toEqual([expect.objectContaining({ all: true })]);

    // Its Open asks this computer's server for its one-time link to the tailnet page, in a tab opened on the press.
    const tab = { location: { href: '' }, close: () => {} };
    const opened = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

    answers['/page-tailnet-link'] = { status: 200, body: { url: 'https://pc.example.ts.net/page?t=abc' } };
    await click('.notice-bell');
    await click('.notice[data-id="unreached"] [data-action="list-notice-action"]');
    await flush();
    expect([opened.mock.calls.length, tab.location.href]).toEqual([1, 'https://pc.example.ts.net/page?t=abc']);
    opened.mockRestore();

    // A later hello without the tailnet name drops Open, and one with no pairing the notice and the line.
    await hello(source, { paired: [{ id: 'id-l', address: 'https://liberty.example.ts.net' }] });
    await click('.notice-bell');
    expect(entry()?.querySelector('[data-action="list-notice-action"]') ?? null).toBeNull();
    await click('.notice-bell');
    await hello(source, { paired: [] });
    expect([line(), root.querySelector('.notice-bell')?.getAttribute('aria-label')]).toEqual([null, 'Notices']);
    page.close();
  });
  it('shows a main action that waits in place, dimmed with why, in the header and its menu', async () => {
    const { page, source } = start();
    const actions = [{ id: 'approve' as const, label: 'Ship', icon: 'check', group: 'main' as const, form: null, disabled: 'You can approve once the agent stops working.' }];

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions, main: 'Ship' })])] });
    const main = root.querySelector<HTMLButtonElement>('.header .row-main')!;

    expect([main.textContent, main.disabled, main.getAttribute('data-tip')]).toEqual(['Ship', true, 'You can approve once the agent stops working.']);
    await click('button.actions');
    expect(root.querySelector<HTMLButtonElement>('.actions-menu [data-id="approve"]')?.disabled).toBe(true);
    page.close();
  });
  it("runs the selected work item's row actions from the header: the main button, Stop session and Delete after their question, and Snooze with a choice", async () => {
    const { page, source } = start();
    const actions = [
      { id: 'approve' as const, label: 'Approve', icon: 'check', group: 'main' as const, form: null },
      { id: 'stop' as const, label: 'Stop session', icon: 'debug-stop', group: 'work' as const, form: pageForm('Stop the session for gh 1?', 'Stop session', { detail: 'It stops.', danger: true }) },
      { id: 'mark-done' as const, label: 'Mark done', icon: 'pass', group: 'state' as const, form: null },
      { id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Fix it') },
      { id: 'unsnooze' as const, label: 'Unsnooze', icon: 'debug-restart', group: 'state' as const, form: null },
      { id: 'delete' as const, label: 'Delete', icon: 'trash', group: 'asking' as const, form: pageForm('Delete gh 1?', 'Delete', { detail: 'Gone.', danger: true }) },
    ];

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions, main: 'Approve' })])] });
    expect(root.querySelector('.header .row-main')!.textContent).toBe('Approve');
    // Its label is its tooltip too and a span of its own, which the phone's layout keeps for a screen reader and does not draw (page.css).
    expect(root.querySelector('.header .row-main')!.getAttribute('data-tip')).toBe('Approve');
    expect(root.querySelector('.header .row-main > .row-main-label')!.textContent).toBe('Approve');
    await click('.header .row-main');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, workItemId: 1, id: 'approve' });
    expect(root.querySelector('.header .row-main .codicon-check')).not.toBeNull();

    await click('button.actions');
    // The row menu's groups: main, work, state, what the row opens, and what asks first.
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Approve', 'Stop session', 'Mark done', 'Snooze…', 'Unsnooze', 'Delete']);
    expect(root.querySelectorAll('.actions-menu .menu-separator')).toHaveLength(3);
    await click('.actions-menu [data-id="unsnooze"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 1, id: 'unsnooze' });
    await click('button.actions');
    await click('.actions-menu [data-id="stop"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Stop the session for gh 1?');
    posts = [];
    await click('.dialog [data-action="dialog-cancel"]');
    expect(root.querySelector('.dialog')).toBeNull();
    expect(posts).toEqual([]);

    await click('button.actions');
    await click('.actions-menu [data-id="delete"]');
    // The question starts on Cancel, and neither Enter nor Ctrl+Enter deletes.
    expect(document.activeElement).toBe(root.querySelector('.dialog [data-action="dialog-cancel"]'));
    root.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await rendered();
    root.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await rendered();
    await flush();
    expect(posts).toEqual([]);
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Delete gh 1?');
    answers['/row-action'] = { status: 409, body: { error: 'This action is no longer available for the work item.' } };
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'delete', workItemId: 1 });
    // A refusal shows in the toast, in the warning colors, rather than over the composer.
    expect(root.querySelector('.toast.toast-danger .toast-text')!.textContent).toBe('This action is no longer available for the work item.');
    expect(root.querySelector('.toast.toast-danger')!.getAttribute('role')).toBe('alert');
    expect(root.querySelector('#composer .toast, #composer [role="alert"]')).toBeNull();
    expect(root.querySelector('.dialog')).toBeNull();

    answers['/row-action'] = { status: 200, body: { done: true } };
    posts = [];
    await click('button.actions');
    await click('.actions-menu [data-id="snooze"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Snooze');
    expect(root.querySelector('.dialog-subtitle')!.textContent).toBe('Fix it');
    const second = root.querySelectorAll<HTMLInputElement>('.dialog input[type="radio"]')[1]!;

    second.checked = true;
    second.dispatchEvent(new Event('change', { bubbles: true }));
    await rendered();
    // A stream event redraws the page; the choice stays.
    source.emit('list', { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions, main: 'Approve' })])] });
    await rendered();
    expect(root.querySelectorAll<HTMLInputElement>('.dialog input[type="radio"]')[1]!.checked).toBe(true);
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toEqual(expect.objectContaining({ id: 'snooze', until: expect.any(Number) }));
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).not.toHaveProperty('comment');

    // The menu belongs to the work item it was opened on.
    await click('button.actions');
    act(() => {
      root.querySelector('#list [data-work-item="1"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      root.querySelector<HTMLElement>('#list [data-work-item="1"]')!.click();
    });
    await rendered();
    expect(root.querySelector('.actions-menu')).toBeNull();
    page.close();
  });
  it("keeps the ticket's title in the header's tooltip while a new session is drafted in a named work item", async () => {
    const { page, source } = start();
    const named = listRow(1, { title: 'Badge', sourceTitle: 'Fix it' });

    await hello(source, { groups: [listGroup('progress', [named])], scope: { ...scope, title: 'Badge', workItem: { ...scope.workItem, title: 'Badge' } } });
    await click('[data-action="picker"]');
    await click('[data-action="new-conversation"]');
    await rendered();
    expect(root.querySelector('button.picker .picker-detail')!.textContent).toBe('New session');
    expect(root.querySelector('button.picker')!.getAttribute('data-tip')).toBe('Badge\nTicket title: Fix it');
    page.close();
  });
  it("customizes a work item from the header's Actions menu and the row's menu, shows the ticket's title in the header's tooltip while named, and resets it", async () => {
    const { page, source } = start();
    const named = listRow(1, { title: 'Badge', sourceTitle: 'Fix it', actions: [customizeAction(customizeForm('Badge', { ticketTitle: 'Fix it' }))] });

    await hello(source, { groups: [listGroup('progress', [named])], scope: { ...scope, title: 'Badge', workItem: { ...scope.workItem, title: 'Badge' } } });
    expect(root.querySelector('#list .row .row-title')!.textContent).toBe('Badge');
    expect(root.querySelector('button.picker .title')!.textContent).toBe('Badge');
    expect(root.querySelector('button.picker')!.getAttribute('data-tip')).toBe('Badge\nTicket title: Fix it');

    // The header's Actions menu: Enter in the name saves the fields changed.
    await click('button.actions');
    await click('.actions-menu [data-id="customize"]');
    expect(root.querySelector('.dialog-title')!.textContent).toBe('Customize work item');
    const box = root.querySelector<HTMLInputElement>('.dialog input.dialog-line')!;

    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(['Badge', 0, 5]);
    box.value = ' Inbox badge ';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    await click('.dialog .color-swatch[data-color="purple"]');
    await click('.dialog .dialog-check input');
    // A pin needs a tile: Save waits for one, and Letter starts on the name's first letter.
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(true);
    await click('.dialog [data-tile-kind="letter"]');
    expect(root.querySelector<HTMLButtonElement>('.dialog [data-action="dialog-go"]')!.disabled).toBe(false);
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toEqual({ pageKey: 'pk', scopeGen: expect.any(Number) as unknown, opId: expect.any(String) as unknown, workItemId: 1, id: 'customize', text: 'Inbox badge', letter: 'I', color: 'purple', pinned: true });
    await rendered();
    expect(root.querySelector('.dialog')).toBeNull();

    // The row's own menu: Reset clears the name, the icon and the color, and leaves the pin.
    act(() => void root.querySelector('#list .row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
    await rendered();
    await click('#list .row-menu [data-id="customize"]');
    await click('.dialog [data-action="dialog-clear"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toEqual(expect.not.objectContaining({ pinned: expect.anything() as unknown }));
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 1, id: 'customize', text: '', icon: null, color: null });

    // Once reset, the row has the ticket's title alone.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])] });
    await rendered();
    expect(root.querySelector('#list .row .row-title')!.textContent).toBe('Fix it');
    page.close();
  });
  it("draws a work item's icon tile before its title in its row and the header, and on a phone the Pinned group atop the list with the pins' needs-you dots, each pinned row there alone", async () => {
    const { page, source } = start();
    const pin = { id: 'pin', label: 'Pin', icon: 'pin', group: 'notes' as const, form: null };
    const groups = [
      listGroup('blocked', [listRow(3, { title: 'Ask', pinnedAt: 20, questions: 2, harness: { id: 'claude', live: true }, actions: [] }), listRow(2, { title: 'Side', actions: [pin] }), listRow(6, { title: 'Wait', pinnedAt: 60 })], { title: 'Blocked on you' }),
      listGroup('review', [listRow(4, { title: 'Pick', pinnedAt: 40, questions: 1, harness: { id: 'claude', live: true } }), listRow(5, { title: 'Look', pinnedAt: 50, tile: { icon: null, letter: 'L', color: 'green' } })], { title: 'Ready for review' }),
      listGroup('progress', [listRow(1, { title: 'Fix it', pinnedAt: 10, tile: { icon: ROCKET, letter: null, color: 'teal' } })], { title: 'In progress' }),
      listGroup('done', [listRow(9, { title: 'Shipped', pinnedAt: 30, band: 'Today' })], { title: 'Done' }),
    ];

    await hello(source, { groups });
    const sections = [...root.querySelectorAll<HTMLElement>('#list .group')];

    // A pinned work item's row shows only in the Pinned group, and only it counts the row.
    const listed = (): unknown[] =>
      [...root.querySelectorAll<HTMLElement>('#list .group')].map((one) => [one.dataset['group'], one.querySelector('.group-title')?.textContent, one.querySelector('.group-count')?.textContent, [...one.querySelectorAll('.row-title')].map((title) => title.textContent)]);
    expect(listed()).toEqual([
      ['pinned', 'Pinned', '6', ['Fix it', 'Ask', 'Shipped', 'Pick', 'Look', 'Wait']],
      ['blocked', 'Blocked on you', '1', ['Side']],
      ['review', 'Ready for review', '0', []],
      ['progress', 'In progress', '0', []],
      ['done', 'Done', '0', []],
    ]);
    expect(root.querySelectorAll('#list .row[data-row="item:3"]')).toHaveLength(1);
    // Done is folded; a done row's band stays in Done.
    expect(root.querySelector('#list .group[data-group="pinned"] .band')).toBeNull();
    // In the Pinned group, a row with questions to answer shows the question dot alone; one Blocked on you with none, the amber dot; Ready for
    // review, neither.
    const [pinned] = sections;

    expect([...pinned!.querySelectorAll('.row')].map((row) => [row.querySelector('.row-title')?.textContent, row.querySelector('.needs-you-dot') !== null, row.querySelector('.questions') !== null])).toEqual([
      ['Fix it', false, false],
      ['Ask', false, true],
      ['Shipped', false, false],
      ['Pick', false, true],
      ['Look', false, false],
      ['Wait', true, false],
    ]);
    expect(pinned!.querySelector('.needs-you-dot')?.className).toBe('needs-you needs-you-dot');
    expect(pinned!.querySelector('.needs-you-dot')?.textContent).toBe('');
    // The question dot: the needs-you dot on line 3, never a count, in its text or name.
    const mark = pinned!.querySelector<HTMLElement>('.row[data-row="item:3"] .questions')!;

    expect([mark.parentElement!.className, mark.querySelector('.question-dot')?.className, mark.querySelector('.question-dot')?.textContent, mark.getAttribute('aria-label'), mark.getAttribute('aria-description')]).toEqual(['row-line row-details', 'needs-you question-dot', '', 'Questions to answer', 'Opens the work item at its questions']);
    expect(root.querySelector('#list .row-badge, #list .icon-strip-badge')).toBeNull();
    // The tile takes the source logo's place in the row.
    const fixIt = pinned!.querySelector('.row[data-row="item:1"]')!;
    expect(fixIt.querySelector('.row-source > .work-tile')?.className).toBe('work-tile tile-teal row-tile');
    expect(fixIt.querySelector('.row-source .source-logo, .row-source img')).toBeNull();
    // A letter's tile takes it too, with its letter.
    expect(pinned!.querySelector('.row[data-row="item:5"] .row-source > .work-tile')?.outerHTML).toBe('<span class="work-tile tile-green row-tile" aria-hidden="true"><span class="work-tile-letter">L</span></span>');
    // The header's button has no tile, only the session's mark.
    expect(root.querySelector('button.picker .work-tile')).toBeNull();

    // Unpinned, a work item's row goes back to its status group.
    source.emit('list', { groups: [listGroup('blocked', [listRow(3, { title: 'Ask', questions: 2, harness: { id: 'claude', live: true }, actions: [] }), listRow(2, { title: 'Side', actions: [pin] })], { title: 'Blocked on you' }), ...groups.slice(1)] });
    await rendered();
    expect(listed()).toEqual([
      ['pinned', 'Pinned', '4', ['Fix it', 'Shipped', 'Pick', 'Look']],
      ['blocked', 'Blocked on you', '2', ['Ask', 'Side']],
      ['review', 'Ready for review', '0', []],
      ['progress', 'In progress', '0', []],
      ['done', 'Done', '0', []],
    ]);
    const blocked = root.querySelector<HTMLElement>('#list .group[data-group="blocked"]');

    // A sixth pin is refused with why, in the toast: a refusal that says only "not now" is a plain card, not a failure.
    answers['/row-action'] = { status: 409, body: { error: 'At most 5 work items can be pinned. First unpin a work item.', code: 'not-now' } };
    act(() => void blocked!.querySelectorAll('.row')[1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
    await rendered();
    await click('#list .row-menu [data-id="pin"]');
    await flush();
    // The row's control runs once the work item it selected shows.
    source.emit('scope', { scope: { ...scope, title: 'Side', scopeGen: 4, workItem: { ...scope.workItem, workItemId: 2, title: 'Side' }, workItemId: 2 } });
    await rendered();
    await flush();
    await rendered();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).at(-1)?.body).toMatchObject({ workItemId: 2, id: 'pin' });
    expect(root.querySelector('.toast.toast-default .toast-text')!.textContent).toBe('At most 5 work items can be pinned. First unpin a work item.');

    page.close();
  });
  it("shows the pinned work items wider than a phone on the unpinned list's strip and in the Pinned group atop the list, opens one from its icon and Customize from its menu", async () => {
    window.innerWidth = 1920;
    localStorage.setItem('volant.listUnpinned', '1');
    const { page, source } = start();
    const customize = customizeAction(customizeForm('Side', { pinned: true }));

    await hello(source, {
      groups: [
        listGroup('blocked', [listRow(3, { title: 'Ask', pinnedAt: 3, questions: 2, harness: { id: 'claude', live: true }, actions: [] })], { title: 'Blocked on you' }),
        listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side', search: 'side', pinnedAt: 5, actions: [customize] })], { title: 'In progress' }),
      ],
    });
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    const sections = [...root.querySelectorAll<HTMLElement>('#list .group')];

    expect(sections.map((one) => [one.dataset['group'], [...one.querySelectorAll('.row-title')].map((title) => title.textContent)])).toEqual([
      ['pinned', ['Ask', 'Side']],
      ['blocked', []],
      ['progress', ['Fix it']],
    ]);
    // A Blocked on you pinned row with questions to answer shows the question dot, not the pinned dot.
    expect([...sections[0]!.querySelectorAll('.row')].map((row) => [row.querySelector('.questions') !== null, row.querySelector('.needs-you-dot') !== null])).toEqual([[true, false], [false, false]]);
    // A status group counts only the rows it lists.
    expect(sections.map((one) => one.querySelector('.group-count')?.textContent)).toEqual(['2', '0', '1']);
    // The focus on a pinned row makes it the list's Tab stop.
    const side = sections[0]!.querySelectorAll<HTMLElement>('.row')[1]!;
    act(() => side.focus());
    expect([...root.querySelectorAll<HTMLElement>('#list .row')].map((row) => [row.dataset['row'], row.tabIndex])).toEqual([['item:3', -1], ['item:2', 0], ['item:1', -1]]);
    // A search that matches a pinned work item shows its row in the Pinned group alone.
    await click('[data-action="list-search"]');
    const search = root.querySelector<HTMLInputElement>('.search-box')!;
    const searchFor = (text: string): void => {
      search.value = text;
      search.dispatchEvent(new Event('input', { bubbles: true }));
    };
    searchFor('Side');
    await vi.waitFor(() => expect([...root.querySelectorAll<HTMLElement>('#list .row')].map((row) => [row.closest<HTMLElement>('.group')!.dataset['group'], row.dataset['row']])).toEqual([['pinned', 'item:2']]));
    // In progress, whose only match is pinned, is left out.
    expect([...root.querySelectorAll<HTMLElement>('#list .group')].map((one) => one.dataset['group'])).toEqual(['pinned']);
    searchFor('');
    await vi.waitFor(() => expect(root.querySelectorAll('#list .row')).toHaveLength(3));
    expect([...root.querySelectorAll<HTMLElement>('.icon-strip-pinned')].map((one) => one.dataset['pinned'])).toEqual(['3', '2']);

    await click('.icon-strip-pinned[data-pinned="2"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/select')).at(-1)?.body).toMatchObject({ workItemId: 2 });

    act(() => void root.querySelector('.icon-strip-pinned[data-pinned="2"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await rendered();
    await flush();
    source.emit('scope', { scope: { ...scope, title: 'Side', scopeGen: 4, workItem: { ...scope.workItem, workItemId: 2, title: 'Side' }, workItemId: 2 } });
    await rendered();
    await flush();
    await rendered();
    expect(root.querySelector('.dialog-title')?.textContent).toBe('Customize work item');
    expect(root.querySelector<HTMLInputElement>('.dialog .dialog-check input')?.checked).toBe(true);
    page.close();
    resizeTo(700);
  });
  it('draws the pinned icons on the strip whether or not the list is pinned, and while the column maximizes', async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');
    const { page, source } = start();

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side', pinnedAt: 5 })], { title: 'In progress' })] });
    const shown = () => [
      root.querySelector('.side-head .list-pin')?.getAttribute('aria-label'),
      [...root.querySelectorAll<HTMLElement>('#list .group')].map((one) => one.dataset['group']),
      [...root.querySelectorAll<HTMLElement>('.icon-strip-pinned')].map((one) => one.dataset['pinned']),
      root.querySelectorAll('.icon-strip > .icon-strip-rule').length,
    ];

    // Pinned, the list's Pinned group and the strip both show the pinned work item.
    expect(shown()).toEqual(['Unpin list', ['pinned', 'progress'], ['2'], 1]);
    await click('.side-head .list-pin');
    expect(shown()).toEqual(['Pin list', ['pinned', 'progress'], ['2'], 1]);
    await click('.side-head .list-pin');
    expect(shown()).toEqual(['Unpin list', ['pinned', 'progress'], ['2'], 1]);
    // The Changes diff maximized covers the pinned list; the strip keeps the pinned icons, and restored too.
    await click('#detail .changes-tab');
    await click('#detail .panel-max');
    expect([root.classList.contains('maximized'), root.querySelector('#detail .changes-tab[aria-selected="true"]') !== null]).toEqual([true, true]);
    expect(shown().slice(2)).toEqual([['2'], 1]);
    await click('#detail .panel-max');
    expect(shown()).toEqual(['Unpin list', ['pinned', 'progress'], ['2'], 1]);
    // The status groups show throughout.
    expect(root.querySelectorAll('.icon-strip [data-group]')).toHaveLength(5);
    page.close();
    resizeTo(700);
  });
  it("runs a row's control by its ID whatever its label says, so a reworded label runs the same action", async () => {
    const { page, source } = start();
    const reworded = [
      { id: 'approve' as const, label: 'Ship it', icon: 'check', group: 'main' as const, form: null },
      { id: 'mark-done' as const, label: 'Close out', icon: 'pass', group: 'state' as const, form: null },
    ];

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', actions: reworded, main: 'Ship it' })])] });
    await click('.header .row-main');
    await flush();
    await click('button.actions');
    await click('.actions-menu [data-id="mark-done"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/row-action')).map((post) => post.body)).toEqual([expect.objectContaining({ workItemId: 1, id: 'approve' }), expect.objectContaining({ workItemId: 1, id: 'mark-done' })]);
    expect(posts.filter((post) => post.url.endsWith('/row-action')).some((post) => 'label' in post.body)).toBe(false);
    page.close();
  });
  const START = { id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null };
  const RUN_AS = { 'dev:fix': { harness: 'claude', model: { id: 'opus-9' } }, 'dev:build': { harness: 'claude' } };
  /** The server fills a pool ticket's prompt for the playbook asked for. */
  const poolDraft = (prompt: string) => ({ status: 200, body: { playbook: 'dev:fix', playbooks: Object.entries(RUN_AS).map(([name, runAs]) => ({ name, runAs })), own: null, prompt, files: true } });
  const poolBox = () => root.querySelector<HTMLTextAreaElement>('#composer textarea')!;
  const typeIn = async (text: string) => {
    act(() => {
      poolBox().value = text;
      poolBox().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await rendered();
  };
  const settled = async () => {
    for (let at = 0; at < 3; at++) {
      await flush();
      await rendered();
    }
  };
  const menuOf = async (row: string) => {
    act(() => void root.querySelector<HTMLElement>(`#list .row[data-row="${row}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    await rendered();
  };
  const picks = () => posts.filter((post) => post.url.endsWith('/pool-action')).map((post) => post.body);

  it("asks before a click on a pool ticket discards the list header's New session message, and opens the pool draft on Discard", async () => {
    const { page, source } = start();
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'gh 9', url: 'https://github.com/o/r/issues/9', actions: [START], main: 'start', playbook: 'dev:fix' });

    await hello(source, { groups: [listGroup('unstarted', [pool])] });
    await click('[data-action="list-new-session"]');
    await typeIn('Keep me?');
    // Keep stays on the draft; Discard opens the pool ticket's start draft in its place.
    await click('#list [data-row="ticket:9"]');
    await click('[data-action="leave-keep"]');
    expect([root.querySelector('.new-session-head .title')?.textContent, poolBox().value]).toEqual(['New session', 'Keep me?']);
    await click('#list [data-row="ticket:9"]');
    await click('[data-action="leave-discard"]');
    await settled();
    expect([root.querySelector('.new-session-head'), root.querySelector('.pool-head .title')?.textContent, poolBox().value]).toEqual([null, 'Pool ticket', 'Fix the ticket.']);
    page.close();
  });

  it("opens a pool ticket's start draft with its playbook's prompt on a click, as a not-started work item's, and picks it with the box as shown", async () => {
    const { page, source } = start();
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'gh 9', url: 'https://github.com/o/r/issues/9', actions: [START], main: 'start', playbook: 'dev:fix' });

    answers['/pool-start-draft'] = poolDraft('Fix #9.');
    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })]), listGroup('unstarted', [pool])] });
    posts = [];
    await click('#list [data-row="ticket:9"]');
    await settled();
    expect(root.querySelector('#list .row-menu')).toBeNull();
    // The server keeps the page's work item: a pool ticket has none to select.
    expect(posts.some((post) => post.url.endsWith('/select'))).toBe(false);
    expect([root.querySelector('.pool-head .title')?.textContent, root.querySelector('#panel .new-session-pane')?.textContent, root.querySelector('#list .row.selected')?.getAttribute('data-row'), root.classList.contains('launch-open')]).toEqual(['Pool ticket', 'Not started', 'ticket:9', true]);
    expect([poolBox().value, root.querySelector('#composer [data-action="model-picker"]')?.textContent]).toEqual(['Fix #9.', 'opus-9']);

    // Another playbook refills an untouched box, and asks before it replaces an edited one.
    answers['/pool-start-draft'] = poolDraft('Build #9.');
    await click('#composer [data-action="start-playbook"]');
    expect([...root.querySelectorAll('.start-choice-menu .menu-row')].map((one) => one.textContent)).toEqual(['dev:fix', 'dev:build']);
    await click('.start-choice-menu .menu-row[data-value="dev:build"]');
    await settled();
    expect(posts.filter((post) => post.url.endsWith('/pool-start-draft')).at(-1)?.body).toMatchObject({ ticketId: 9, playbook: 'dev:build' });
    expect(poolBox().value).toBe('Build #9.');
    await typeIn('Build #9 on staging.');
    await click('#composer [data-action="start-playbook"]');
    await click('.start-choice-menu .menu-row[data-value="dev:fix"]');
    expect(root.querySelector('[data-action="start-replace"]')).not.toBeNull();
    await click('[data-action="start-replace-keep"]');

    // A refusal keeps the draft, with why; the head's Start sends the same draft.
    answers['/pool-action'] = { status: 409, body: { error: 'This ticket is no longer in the pool.' } };
    await click('#composer .send');
    await settled();
    expect(picks()).toEqual([expect.objectContaining({ ticketId: 9, id: 'start', prompt: 'Build #9 on staging.', choice: 'dev:build', opId: expect.any(String) })]);
    expect(root.querySelector('#note .start-note')?.textContent).toBe('This ticket is no longer in the pool.');
    answers['/pool-action'] = { status: 200, body: { done: true } };
    await click('.pool-head .row-main');
    await settled();
    expect(picks().at(-1)).toMatchObject({ prompt: 'Build #9 on staging.', choice: 'dev:build' });
    // Started, the draft stays read-only with no Start until the list has the work item, which then opens in its place.
    expect([root.querySelector('.pool-head .title')?.textContent, poolBox().value, poolBox().readOnly, root.querySelector('#composer .send')]).toEqual(['Pool ticket', 'Build #9 on staging.', true, null]);
    const started = listRow(42, { title: 'Pool ticket', ticket: 'gh 9', url: pool.url, history: { ticketId: 9, key: 'gh 9' } });
    act(() => source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), started])] }));
    await settled();
    expect(posts.filter((post) => post.url.endsWith('/select')).at(-1)?.body).toMatchObject({ workItemId: 42 });
    expect([root.querySelector('.opening-head .title')?.textContent, location.hash]).toEqual(['Pool ticket', '#w=42']);
    // Back in the pool, the ticket has a new draft.
    act(() => source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })]), listGroup('unstarted', [pool])] }));
    await settled();
    expect([root.querySelector('.pool-head'), JSON.parse(localStorage.getItem('volant.composerDrafts') ?? '{}')['pool:ticket:9']]).toEqual([null, undefined]);
    answers['/pool-start-draft'] = poolDraft('Fix #9.');
    await click('#list [data-row="ticket:9"]');
    await settled();
    expect(poolBox().value).toBe('Fix #9.');
    page.close();
  });

  it.each([
    ['opens the work item when the list has it before the answer', { ticketId: 9 }, 42],
    ['shows the work item before again when the ticket left the pool without a start', { ticketId: 8 }, null],
  ])("%s", async (_name, history, opens) => {
    const { page, source } = start();
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', actions: [START], main: 'start', playbook: 'dev:fix' });
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it' })])];
    let answer = (): void => {};

    answers['/pool-start-draft'] = poolDraft('Fix #9.');
    answers['/pool-action'] = { status: 200, body: { done: true }, wait: new Promise((resolve) => { answer = resolve; }) };
    await hello(source, { groups: [...groups, listGroup('unstarted', [pool])] });
    await click('#list [data-row="ticket:9"]');
    await settled();
    if (opens !== null) await click('#composer .send');
    act(() => source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(42, { title: 'Other', history: { ...history, key: 'gh 9' } })])] }));
    answer();
    await settled();
    expect(root.querySelector('.pool-head')).toBeNull();
    expect(posts.filter((post) => post.url.endsWith('/select')).at(-1)?.body['workItemId'] ?? null).toBe(opens);
    page.close();
  });

  it("keeps a pool ticket's edited draft when another row or New session shows, and Start on a row never sends another ticket's draft", async () => {
    const { page, source } = start();
    const pooled = (ticketId: number) => listRow(0, { workItemId: null, ticketId, title: `Pool ${ticketId}`, ticket: `gh ${ticketId}`, url: `https://github.com/o/r/issues/${ticketId}`, actions: [START], main: 'start', playbook: 'dev:fix' });

    answers['/pool-start-draft'] = poolDraft('Fix it.');
    await hello(source, { groups: [listGroup('unstarted', [pooled(9), pooled(8)])] });
    await click('#list [data-row="ticket:9"]');
    await settled();
    await typeIn('Fix it by Friday.');
    await click('[data-action="list-new-session"]');
    await click('#list [data-row="ticket:8"]');
    await settled();
    expect(poolBox().value).toBe('Fix it.');

    // Ticket 9's changed draft is out of view, so Start shows it and sends nothing.
    await menuOf('ticket:9');
    expect([...root.querySelectorAll('#list .row-menu .menu-row')].map((one) => one.textContent)).toEqual(['Start…', 'Open ticket']);
    await click('#list .row-menu [data-id="start"]');
    await settled();
    expect([picks(), root.querySelector('.pool-head .title')?.textContent, poolBox().value]).toEqual([[], 'Pool 9', 'Fix it by Friday.']);

    // Untouched ticket 8 starts from its row at once, without ticket 9's text, which stays.
    await menuOf('ticket:8');
    await click('#list .row-menu [data-id="start"]');
    await settled();
    expect(picks()).toEqual([{ pageKey: 'pk', opId: expect.any(String), ticketId: 8, id: 'start' }]);
    expect([root.querySelector('.pool-head .title')?.textContent, poolBox().value]).toEqual(['Pool 9', 'Fix it by Friday.']);
    page.close();
  });

  it("fills a pool ticket's draft opened before its triage ended once its row offers Start", async () => {
    const { page, source } = start();
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket' });

    answers['/pool-start-draft'] = { status: 409, body: { error: 'The ticket has no triage result yet.' } };
    await hello(source, { groups: [listGroup('unstarted', [pool])] });
    await click('#list [data-row="ticket:9"]');
    await settled();
    expect([root.querySelector('#note .start-note')?.textContent, poolBox().value]).toEqual([expect.stringContaining('The ticket has no triage result yet.'), '']);
    answers['/pool-start-draft'] = poolDraft('Fix #9.');
    act(() => source.emit('list', { groups: [listGroup('unstarted', [{ ...pool, actions: [START], main: 'start', playbook: 'dev:fix' }])] }));
    await settled();
    expect(poolBox().value).toBe('Fix #9.');
    page.close();
  });

  it("starts the shown work item with its own draft from its row's menu while a pool ticket's draft covers it", async () => {
    const { page, source } = start();
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', actions: [START], main: 'start', playbook: 'dev:fix' });

    answers['/start-draft'] = { status: 200, body: { playbook: 'dev:fix', playbooks: [{ name: 'dev:fix', runAs: { harness: 'claude' } }], own: null, prompt: 'Fix item 1.', files: true } };
    answers['/row-action'] = { status: 200, body: { done: true } };
    await hello(source, { groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [START], main: 'start' }), pool])], sessions: [], items: [], state: null });
    await settled();
    await click('#list [data-row="ticket:9"]');
    await settled();
    await typeIn('For ticket 9 only.');
    await menuOf('item:1');
    await click('#list .row-menu [data-id="start"]');
    await settled();
    expect(picks()).toEqual([]);
    expect(posts.filter((post) => post.url.endsWith('/row-action')).map((post) => post.body)).toEqual([expect.objectContaining({ workItemId: 1, id: 'start', prompt: 'Fix item 1.' })]);
    page.close();
  });

  it("runs a pool ticket's Snooze through pool-action from its row's menu, and its pill opens the ticket outside the extension's host", async () => {
    const { page, source, opened } = start();
    const snooze = { id: 'snooze' as const, label: 'Snooze…', icon: 'clockface', group: 'state' as const, form: snoozeForm('Pool ticket') };
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'gh 9', url: 'https://github.com/o/r/issues/9', actions: [START, snooze], main: 'start', playbook: 'dev:fix' });

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })]), listGroup('unstarted', [pool])] });
    await menuOf('ticket:9');
    expect([...root.querySelectorAll('#list .row-menu .menu-row')].map((one) => one.textContent)).toEqual(['Start', 'Snooze…', 'Open ticket']);
    await click('#list .row-menu [data-id="snooze"]');
    expect([root.querySelector('.dialog-title')!.textContent, root.querySelector('.dialog-subtitle')!.textContent]).toEqual(['Snooze', 'Pool ticket']);
    posts = [];
    answers['/pool-action'] = { status: 200, body: { done: true } };
    await click('.dialog [data-action="dialog-go"]');
    await flush();
    expect(picks()).toEqual([expect.objectContaining({ ticketId: 9, id: 'snooze', until: expect.any(Number) })]);

    // The menu closes on Escape and on a press outside it.
    await menuOf('ticket:9');
    act(() => void root.querySelector('#list .row-menu .menu-row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(root.querySelector('#list .row-menu')).toBeNull();
    await menuOf('ticket:9');
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.querySelector('#list .row-menu')).toBeNull();
    await click('#list [data-row="ticket:9"] [data-link="ticket"]');
    expect([opened, root.querySelector('.pool-head')]).toEqual([['https://github.com/o/r/issues/9'], null]);
    page.close();
  });

  it("offers only the row's opens in the Actions menu while the session has a console", async () => {
    const { page, source } = start();

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens: [{ label: 'Open in VS Code', icon: 'vscode' }] })])] });
    expect(root.querySelector('[data-tab="console"]')).not.toBeNull();
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open in VS Code']);
    page.close();
  });

  it("offers no Open in VS Code on a paired device's page, in the Actions menu or the row's menu, and keeps Open report", async () => {
    const opens = [{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/1/reply.md' }];
    const { page, source } = start(undefined, { local: false });

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens })])] });
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open report']);
    await click('button.actions');
    // A list event drops it too, and the row's own menu shows the same rows.
    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens })])] });
    await rendered();
    act(() => void root.querySelector('#list .row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
    await rendered();
    expect([...root.querySelectorAll('#list .row-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open report', 'History']);
    expect(root.querySelector('[data-action="row-command"]')).toBeNull();
    page.close();
  });

  it("offers no menu on a paired device's row whose only control is Open in VS Code", async () => {
    const { page, source } = start(undefined, { local: false });

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', opens: [{ label: 'Open in VS Code', icon: 'vscode' }] })])] });
    // The header has no menu; History is in More.
    expect(root.querySelector('button.actions')).toBeNull();
    expect(root.querySelector('[data-action="row-command"]')).toBeNull();
    page.close();
  });

  it("opens a row's ticket and link pills in a new tab without selecting the row while the page has no browser pane, and only http or https links", async () => {
    const { page, source, opened } = start();
    const links = [
      { label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false },
      { label: 'Notes', url: 'https://example.test/a?b=1#top', kind: 'url' as const, badge: 'Notes', glyph: '\u{eb15}', color: null, mentioned: false },
      { label: 'Bad', url: 'javascript:alert(1)', kind: 'url' as const, badge: 'Bad', glyph: '\u{eb15}', color: null, mentioned: false },
    ];

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Other', url: 'https://github.com/o/r/issues/2', links })])] });
    // The pane is on but not paired, so it shows no links.
    source.emit('pane', { pane: { enabled: true, extension: 'unpaired', extensionId: 'ext', marker: null, shown: false, error: null } });
    await rendered();
    posts = [];
    await click('#list [data-work-item="2"] [data-link="ticket"]');
    await click('#list [data-work-item="2"] .row-link.link.pr');
    await click('#list [data-work-item="2"] .row-link.link[aria-label^="Notes"]');
    await click('#list [data-work-item="2"] .row-link.link[aria-label^="Bad"]');
    await flush();
    expect(opened).toEqual(['https://github.com/o/r/issues/2', 'https://github.com/o/r/pull/5', 'https://example.test/a?b=1#top']);
    // The link's click is not the row's: nothing is selected.
    expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    // A row without a ticket URL, such as an ad-hoc one, has a primary source icon that opens nothing.
    expect(root.querySelector('#list [data-work-item="1"] .row-source')!.hasAttribute('data-action')).toBe(false);
    page.close();
  });
});
