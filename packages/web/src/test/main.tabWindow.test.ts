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
  /** The refusal of each select; null while the server takes them. */
  let refused: { error: string } | null;
  let page: { close(): void };
  const plan = artifact('chat/plan.md', 'markdown', 'md');
  const mock = artifact('chat/p.html', 'html', 'html');

  beforeEach(() => {
    posts = [];
    windows = [];
    clock = 10_000;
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
      openWindow: (url) => windows.push(url),
    });

    const source = FakeSource.last!;

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true })], state: null, artifacts: [plan, mock], ...patch });
    await rendered();
    return source;
  };
  const selected = () => root.querySelector('.side-switch [aria-selected="true"]')!.getAttribute('aria-label');

  it('opens from the menu at the address of the tab, selected or not', async () => {
    await start('/page/#w=1');

    for (const id of [`artifact:${plan.path}`, `artifact:${mock.path}`]) {
      act(() => void root.querySelector(`.side-switch [data-id="${id}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
      act(() => root.querySelector<HTMLElement>('[data-action="tab-window"]')!.click());
    }

    expect(windows.map((url) => { const at = new URL(url); return [at.pathname + at.search, new URLSearchParams(at.hash.slice(1)).get('w'), new URLSearchParams(at.hash.slice(1)).get('t')]; })).toEqual([
      ['/page/?tab-window', '1', `artifact:${plan.path}`],
      ['/page/?tab-window', '1', `artifact:${mock.path}`],
    ]);
    // The button over the artifact opens the same window.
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
});
