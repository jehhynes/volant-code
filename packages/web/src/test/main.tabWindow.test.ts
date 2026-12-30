import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { artifact, FakeSource, listGroup, listRow, message, NO_ARCHIVE, reply, scope, serverAnswer, session } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

describe('a tab in a window of its own', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let windows: string[];
  let root: HTMLElement;
  let clock: number;
  /** The window the page opened last, and whether the browser opens none. */
  let opened: { closed: boolean; focus: () => void; location: { hash: string; href: string } };
  let blocked: boolean;
  /** The refusal of each select; null while the server takes them. */
  let refused: { error: string } | null;
  let page: { close(): void };
  const plan = artifact('chat/plan.md', 'markdown', 'md');
  const mock = artifact('chat/p.html', 'html', 'html');

  beforeEach(() => {
    posts = [];
    windows = [];
    clock = 10_000;
    blocked = false;
    refused = null;
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    document.title = '';
    window.innerWidth = 1920;
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    page.close();
    vi.restoreAllMocks();
    history.replaceState(null, '', '/#');
  });

  const start = async (address: string, patch: Record<string, unknown> = {}): Promise<FakeSource> => {
    history.replaceState(null, '', address);
    page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => {
        posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
        if (refused !== null && url.endsWith('/select')) return { status: 404, ok: false, json: async () => refused, text: async () => '' } as unknown as Response;
        return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
      }) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource,
      artifactsKept: NO_ARCHIVE,
      now: () => clock,
      openWindow: (url) => (windows.push(url), blocked ? null : (opened = { closed: false, focus: vi.fn<() => void>(), location: { hash: '', href: url } })),
    });

    const source = FakeSource.last!;

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true })], state: null, artifacts: [plan, mock], ...patch });
    await rendered();
    return source;
  };
  const tabs = () => [...root.querySelectorAll<HTMLElement>('.side-switch > [data-id]')].map((tab) => tab.dataset['id']);
  const menu = async (id: string, action: string): Promise<void> => {
    act(() => void root.querySelector(`.side-switch [data-id="${id}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    act(() => root.querySelector<HTMLElement>(`.tab-point-menu [data-action="${action}"]`)!.click());
    await rendered();
  };
  const selected = () => root.querySelector('.side-switch [aria-selected="true"]')!.getAttribute('aria-label');

  it('opens from the menu at the address of the tab, selected or not', async () => {
    await start('/page/#w=1');

    for (const id of [`artifact:${plan.path}`, `artifact:${mock.path}`]) await menu(id, 'tab-window');

    expect(windows.map((url) => { const at = new URL(url); return [at.pathname + at.search, new URLSearchParams(at.hash.slice(1)).get('w'), new URLSearchParams(at.hash.slice(1)).get('t')]; })).toEqual([
      ['/page/?tab-window', '1', `artifact:${plan.path}`],
      ['/page/?tab-window', '1', `artifact:${mock.path}`],
    ]);
    // The button over the artifact opens the same window.
    opened.closed = true;
    await vi.waitFor(() => expect(tabs()).toContain(`artifact:${mock.path}`));
    act(() => root.querySelector<HTMLElement>(`.side-switch [data-id="artifact:${mock.path}"] .tab-open`)!.click());
    await rendered();
    act(() => root.querySelector<HTMLElement>('.detail-body [data-action="viewer-window"]')!.click());
    expect(windows[2]).toBe(windows[1]);
  });

  it('shows the tab its address names at any width, titled by the tab and the work item, and keeps it when the tab closes elsewhere', async () => {
    window.innerWidth = 500;

    const source = await start(`/page/?tab-window#w=1&t=${encodeURIComponent(`artifact:${mock.path}`)}`);

    expect(root.classList.contains('tab-window')).toBe(true);
    expect(root.classList.contains('wide')).toBe(true);
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    expect(selected()).toBe(mock.title);
    expect(document.title).toBe(`${mock.title} · ${scope.title}`);
    source.emit('tabs', { workItemId: 1, tabs: { tab: null, closed: [{ path: mock.path, updatedAt: mock.updatedAt }] } });
    await rendered();
    expect(selected()).toBe(mock.title);
    expect(location.search).toBe('?tab-window');
    expect(root.querySelectorAll('.detail > .conn-banner-host')).toHaveLength(1);
    expect(root.querySelector('.detail-body [data-action="viewer-window"]')).toBeNull();
    // Escape restores no list and conversation.
    act(() => void root.querySelector('.detail-body')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(root.classList.contains('maximized')).toBe(true);
  });

  it("changes nothing of the page beside it: neither the tabs and start route this device keeps nor the server's tab, no reply seen and no alert", async () => {
    localStorage.setItem('volant.route', '#w=7');
    localStorage.setItem('volant.tabs', '{}');

    const source = await start(`/page/?tab-window#w=1&t=${encodeURIComponent(`artifact:${mock.path}`)}`);

    source.emit('needs', { items: [{ workItemId: 2, message: 'Volant Code: Side needs you' }] });

    for (let checks = 0; checks < 3; checks++) {
      clock += 60_000;
      window.dispatchEvent(new Event('focus'));
      await rendered();
    }

    window.dispatchEvent(new Event('pagehide'));
    expect(localStorage.getItem('volant.route')).toBe('#w=7');
    expect(localStorage.getItem('volant.tabs')).toBe('{}');
    expect(posts.filter(({ url }) => /page-tabs|\/seen/.test(url))).toEqual([]);
    expect(root.querySelector('#toast')!.textContent).toBe('');
  });

  it('shows the earlier session its address names, and names it for a window opened from it', async () => {
    const target = `#w=1&t=${encodeURIComponent(`artifact:${mock.path}`)}`;

    await start(`/page/?tab-window=s1${target}`, { scope: { ...scope, sessionId: 's1', earlier: true } });
    expect(selected()).toBe(mock.title);
    act(() => void root.querySelector(`.side-switch [data-id="artifact:${plan.path}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    act(() => root.querySelector<HTMLElement>('[data-action="tab-window"]')!.click());
    expect(new URL(windows[0]!).search).toBe('?tab-window=s1');
    page.close();
    posts = [];
    await start(`/page/?tab-window=s1${target}`, { scope: null, artifacts: [], items: [] });
    expect(posts.find(({ url }) => url.endsWith('/select'))?.body).toMatchObject({ workItemId: 1, sessionId: 's1' });
  });

  it('says why its work item did not open, with Try again and no way back to a list it has not', async () => {
    refused = { error: 'The work item was deleted.' };
    await start('/page/?tab-window#w=1&t=changes', { scope: null, artifacts: [], items: [] });
    await vi.waitFor(() => expect(root.querySelector('.detail-body .opening-why')?.textContent).toBe('The work item was deleted.'));
    expect([...root.querySelectorAll<HTMLElement>('.detail-body [data-action]')].map((one) => one.dataset['action'])).toEqual(['open-retry']);
  });

  it('keeps its pane, which says why, once its work item is deleted', async () => {
    const source = await start('/page/?tab-window#w=1&t=changes');

    source.emit('scope', { scope: { ...scope, workItemId: null, workItem: null, worktrees: [] } });
    source.emit('scope', { scope: null });
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.querySelector('.detail-body .empty-pane')).not.toBeNull();
  });

  it("joins a message the server gives back to the draft the device keeps now, once, never to the window's own older one", async () => {
    localStorage.setItem('volant.drafts', JSON.stringify({ 1: 'old' }));

    const source = await start('/page/?tab-window#w=1&t=changes');
    const back = message('m9', 9, { delivery: 'not-sent', error: 'Stopped.', text: 'words' });
    const [key] = Object.keys(JSON.parse(localStorage.getItem('volant.drafts')!) as object);
    const draft = () => (JSON.parse(localStorage.getItem('volant.drafts')!) as Record<string, string>)[key!];

    localStorage.setItem('volant.drafts', JSON.stringify({ [key!]: 'newer words here' }));

    for (let times = 0; times < 2; times++) {
      source.emit('message', { message: back, giveBack: true });
      await rendered();
      expect(draft()).toBe('newer words here\n\nwords');
    }
  });

  it('stands in for its tab: the tab leaves the strip without closing, comes forward when chosen, and is back once the window closes', async () => {
    const id = `artifact:${mock.path}`;
    const row = () => act(() => {
      root.querySelector<HTMLElement>('#detail [data-action="tab-menu"]')!.click();
    });

    await start('/page/#w=1');
    act(() => root.querySelector<HTMLElement>(`.side-switch [data-id="${id}"] .tab-open`)!.click());
    await rendered();
    posts = [];
    await menu(id, 'tab-window');
    expect(tabs()).not.toContain(id);
    expect(selected()).toBe(plan.title);
    row();
    act(() => root.querySelector<HTMLElement>(`#detail .tab-menu [data-path="${mock.path}"]`)!.click());
    await rendered();
    expect(opened.focus).toHaveBeenCalledTimes(1);
    expect(windows).toHaveLength(1);
    expect(selected()).toBe(plan.title);
    opened.closed = true;
    await vi.waitFor(() => expect(tabs()).toContain(id));
    // Another tab shows, so the tab back does not take its place, and the server heard of none of it.
    expect(selected()).toBe(plan.title);
    expect(posts.filter(({ url }) => url.includes('page-tabs'))).toEqual([]);
  });

  it('keeps a tab whose window the browser did not open', async () => {
    blocked = true;
    await start('/page/#w=1');
    await menu(`artifact:${mock.path}`, 'tab-window');
    expect(windows).toHaveLength(1);
    expect(tabs()).toContain(`artifact:${mock.path}`);
  });

  it('has a window back after a reload of the page, once the window says which tab it is, and takes no word from another origin', async () => {
    const said = { tabWindow: { item: '/1', tab: `artifact:${mock.path}` } };
    const source = { closed: false, focus: vi.fn(), opener: null as unknown, location: { hash: '', href: `${location.origin}/page/?tab-window#w=1` } };
    const say = (origin: string) => window.dispatchEvent(Object.defineProperty(new MessageEvent('message', { data: said, origin }), 'source', { value: source }));

    await start('/page/#w=1');
    say('https://elsewhere.example');
    await rendered();
    expect(tabs()).toContain(`artifact:${mock.path}`);
    // Nor from a window that another page opened.
    say(location.origin);
    await rendered();
    expect(tabs()).toContain(`artifact:${mock.path}`);
    source.opener = window;
    say(location.origin);
    await rendered();
    expect(tabs()).not.toContain(`artifact:${mock.path}`);
    // The window went to another page of this site, so it stands in for the tab no longer.
    source.location.href = `${location.origin}/page/#w=2`;
    await vi.waitFor(() => expect(tabs()).toContain(`artifact:${mock.path}`));
  });

  it('leaves the empty panel once the last tab is closed or in a window, and shows a tab that comes back to it', async () => {
    await start('/page/#w=1', { scope: { ...scope, worktrees: [] } });
    await menu(`artifact:${plan.path}`, 'tab-close');
    act(() => root.querySelector<HTMLElement>(`.side-switch [data-id="artifact:${mock.path}"] .tab-open`)!.click());
    await rendered();
    await menu(`artifact:${mock.path}`, 'tab-window');
    // The Console is the last tab left, so it shows.
    expect(tabs()).toEqual(['console']);
    expect(selected()).toBe('Console');
    await menu('console', 'tab-close');
    expect(tabs()).toEqual([]);
    expect(root.querySelector('#detail .empty-mark')).not.toBeNull();
    expect(root.querySelector('#detail .no-tab button')).toBeNull();
    opened.closed = true;
    await vi.waitFor(() => expect(selected()).toBe(mock.title));
  });

  it('closes Changes and Files for the work item on this device, opened again from the empty panel or More, and on another page of the device too', async () => {
    const answered = async (address: string) => {
      const source = await start(address, { artifacts: [] });

      await vi.waitFor(() => expect(tabs()).toContain('files'));
      return source;
    };
    const button = (id: string) => root.querySelector<HTMLElement>(`#detail .no-tab [data-action="open-${id}"]`);

    await answered('/page/#w=1');
    for (const id of ['changes', 'files']) await menu(id, 'tab-close');
    expect(tabs()).not.toContain('changes');
    if (tabs().includes('console')) await menu('console', 'tab-close');
    expect(tabs()).toEqual([]);
    expect([button('changes')!.textContent, button('files')!.textContent]).toEqual(['Changes', 'Files']);
    act(() => button('files')!.click());
    await rendered();
    expect(tabs()).toEqual(['files']);
    // Kept by a reload.
    page.close();
    await start('/page/#w=1', { artifacts: [] });
    await vi.waitFor(() => expect(tabs()).toContain('files'));
    expect(tabs()).not.toContain('changes');
    act(() => root.querySelector<HTMLElement>('#detail [data-action="tab-menu"]')!.click());
    act(() => root.querySelector<HTMLElement>('#detail .tab-menu [data-action="diff-tab"]')!.click());
    await rendered();
    expect(tabs()).toContain('changes');
    // Another page of this device closed Files.
    localStorage.setItem('volant.closedTabs', JSON.stringify({ '/1': ['files'] }));
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'volant.closedTabs' })));
    await rendered();
    expect(tabs()).not.toContain('files');
  });

  it('shows Changes once the work item has a worktree, though its last tab was closed before', async () => {
    const without = { scope: { ...scope, worktrees: [] }, artifacts: [plan], sessions: [] };
    const source = await start('/page/#w=1', without);

    await menu(`artifact:${plan.path}`, 'tab-close');
    expect(root.querySelector('#detail .no-tab')).not.toBeNull();
    source.emit('scope', { scope });
    await vi.waitFor(() => expect(selected()).toMatch(/^Changes/));
  });

  it("leaves the panel as it is when another work item's window closes", async () => {
    const source = await start('/page/#w=1', { scope: { ...scope, worktrees: [] }, artifacts: [plan], sessions: [] });

    await menu(`artifact:${plan.path}`, 'tab-window');
    source.emit('scope', { scope: { ...scope, workItemId: 2, worktrees: [] } });
    source.emit('hello', { key: 'pk', groups: [], scope: { ...scope, workItemId: 2, worktrees: [] }, sessions: [], items: [], state: null, artifacts: [plan] });
    await rendered();
    // The page stops watching once it saw the window closed.
    const stopped = vi.spyOn(globalThis, 'clearInterval');

    opened.closed = true;
    await vi.waitFor(() => expect(stopped).toHaveBeenCalled());
    await rendered();
    expect(root.querySelector('.side-switch [aria-selected="true"]')?.getAttribute('aria-label') ?? null).not.toBe(plan.title);
  });

  it('shows one logo at a time: beside a conversation with no session or no messages the column has none, and with no session no buttons', async () => {
    const drawn = () => [root.querySelectorAll('#panel .empty-mark').length, root.classList.contains('empty-conversation'), root.querySelectorAll('#detail .no-tab button').length];

    localStorage.setItem('volant.closedTabs', JSON.stringify({ '/1': ['changes', 'files'] }));

    for (const [patch, expected] of [
      [{ sessions: [], scope: { ...scope, workItem: null }, items: [] }, [1, true, 0]],
      [{ sessions: [session({ conversation: 'none' } as never)], items: [] }, [1, true, 2]],
    ] as const) {
      await start('/page/#w=1', { artifacts: [], ...patch });
      await vi.waitFor(() => expect(root.querySelector('#detail .no-tab')).not.toBeNull());
      if (root.querySelector('.side-switch [data-id="console"]') !== null) await menu('console', 'tab-close');
      await vi.waitFor(() => expect(drawn()).toEqual(expected));
      page.close();
    }
  });
});
