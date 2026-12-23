import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { timeline } from '../conversation/timelineModel.js';
import { collapsedGroups } from '../list/listState.js';
import { startPage } from '../main.js';
import { BACKOFF_MS, JITTER } from '../connection/connection.js';
import { rendered } from './rendered.js';
import { reply, session, scope, listRow, listGroup, pageForm, resizeTo, FakeSource, serverAnswer } from './pageFixtures.js';
import { FakeDictation, importFakeDictation } from './fakeDictation.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const start = () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });

    return { page, source: FakeSource.last! };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };


  it("opens its stream again after a server restart and offers a paired device's new build without ever reloading by itself", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    history.replaceState(null, '', '#');

    const width = window.innerWidth;
    const reload = vi.fn();
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      return { status: 200, ok: true, json: async () => (url === '/page/ping' ? { build: 'b2', signedIn: true } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });

    window.innerWidth = 375;

    const paired = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000, local: false, build: 'b1', reload });
    const phone = FakeSource.last!;
    const hello = async (key: string) => {
      FakeSource.last!.emit('hello', { key, groups: [listGroup('progress', [listRow(1)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
      await rendered();
    };

    await hello('pk');
    // The server restarts onto build b2: the page's stream fails until the new server answers.
    phone.emit('error', {});
    await rendered();
    expect(phone.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]! * (1 + JITTER));
    await rendered();
    // The page opens its stream again itself, after asking the server's build.
    expect(FakeSource.last).not.toBe(phone);
    await hello('pk2');
    await vi.advanceTimersByTimeAsync(6_000);
    await rendered();
    // No reload for the new build: the page offers one.
    expect(reload).not.toHaveBeenCalled();
    expect(root.querySelector('#toast .toast-primary .toast-body')?.textContent).toBe('Update readyReload');
    expect(root.querySelector('#toast .toast-primary .codicon-sync')?.getAttribute('aria-hidden')).toBe('true');
    root.querySelector<HTMLElement>('#toast [data-action="toast-action"]')!.click();
    await rendered();
    expect(reload).toHaveBeenCalledTimes(1);
    window.innerWidth = width;
    paired.close();
  });

  it("draws the phone's layout on a phone on its side, wider than 768 px, and the tablet's on an iPad (isPhone)", async () => {
    history.replaceState(null, '', '#');

    const width = window.innerWidth;
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    let t = 0;
    const swipe = async (target: Element): Promise<void> => {
      // Fake timers fake performance too, so its clock is mocked after them.
      vi.useFakeTimers();
      vi.spyOn(performance, 'now').mockImplementation(() => t);
      for (const [type, x] of [['touchstart', 150], ['touchmove', 165], ['touchmove', 330]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });

        Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: 200 }] });
        t += 16;
        target.dispatchEvent(event);
        await rendered();
      }

      target.dispatchEvent(Object.defineProperty(new Event('touchend', { bubbles: true }), 'touches', { value: [] }));
      await rendered();
      vi.advanceTimersByTime(400);
      await rendered();
      vi.useRealTimers();
    };

    onTestFinished(() => {
      window.innerWidth = width;
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    // An iPhone 14 on its side: 844 px wide, its screen 390 by 844.
    vi.stubGlobal('screen', { width: 390, height: 844 });
    FakeDictation.on = true;
    window.innerWidth = 844;

    const phone = start();

    phone.source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(true);
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    await flush();
    phone.source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    // Separate views, no drawer, and the conversation a history entry of its own, as in portrait.
    expect(root.classList.contains('listing')).toBe(false);
    expect(root.classList.contains('drawers')).toBe(false);
    expect(history.state).toEqual({ volantConversation: true });
    // Back leaves the work item, so dictation for it stops.
    root.querySelector<HTMLElement>('.composer-mic button.mic')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    await flush();
    expect(root.classList.contains('listing')).toBe(true);
    expect(FakeDictation.last!.aborted).toBe(true);
    // A swipe right over the conversation goes back too.
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(true);
    phone.page.close();
    expect(document.documentElement.classList.contains('phone')).toBe(false);

    // An iPad Air on its side, 1180 px wide, gets the pinned list beside the conversation, and a swipe stays.
    vi.stubGlobal('screen', { width: 820, height: 1180 });
    window.innerWidth = 1180;
    history.replaceState(null, '', '#');
    root = document.createElement('div');
    document.body.replaceChildren(root);

    const tablet = start();

    tablet.source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    await flush();
    tablet.source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('drawers')).toBe(false);
    expect(root.querySelector('.list-pin')).not.toBeNull();
    expect(history.state).not.toEqual({ volantConversation: true });
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(false);

    // Turned to portrait, 820 px wide, it keeps the tablet's layout; a window narrowed under 768 px gets the phone's.
    resizeTo(820);
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    resizeTo(700);
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(true);
    expect(root.classList.contains('drawers')).toBe(false);
    tablet.page.close();
  });

  it("opens the list header's New session as a screen of its own over the phone's list, whose Back and the browser's keep the draft", async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 375;

    const { page, source } = start();
    const listing = () => root.classList.contains('listing');

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope: null });
    await rendered();
    await flush();
    expect(listing()).toBe(true);
    act(() => root.querySelector<HTMLElement>('[data-action="list-new-session"]')!.click());
    await flush();
    await flush();
    expect([listing(), root.querySelector('.new-session-head .title')?.textContent, history.state]).toEqual([false, 'New session', { volantConversation: true }]);
    act(() => {
      const box = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;

      box.value = 'Later.';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await rendered();

    // Back: the list, with no row for the draft; + leads back to it.
    act(() => root.querySelector<HTMLElement>('.new-session-head [data-action="back"]')!.click());
    await vi.waitFor(() => expect(history.state).toBeNull());
    await rendered();
    expect([listing(), root.querySelector('.draft-row')]).toEqual([true, null]);
    act(() => root.querySelector<HTMLElement>('[data-action="list-new-session"]')!.click());
    await flush();
    expect([listing(), root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value]).toEqual([false, 'Later.']);

    // The browser's back does the same.
    history.back();
    await vi.waitFor(() => expect(listing()).toBe(true));
    page.close();
  });

  it('shows the project tiles again when + leads back to a New session whose tile was picked before Back', async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 375;

    const { page, source } = start();
    const projects = [
      { key: 'acme', name: 'ACME', managedBy: null, waiting: false, autoStart: false },
      { key: 'contoso', name: 'Contoso', managedBy: null, waiting: false, autoStart: false },
    ];
    const tiles = () => [...root.querySelectorAll('[data-action="new-project-pick"]')].map((one) => one.getAttribute('data-value'));

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], projects, scope: null });
    await rendered();
    await flush();
    act(() => root.querySelector<HTMLElement>('[data-action="list-new-session"]')!.click());
    await flush();
    await flush();
    expect(tiles()).toEqual(['acme', 'contoso']);
    act(() => root.querySelector<HTMLElement>('[data-action="new-project-pick"][data-value="contoso"]')!.click());
    await rendered();
    expect(tiles()).toEqual([]);
    act(() => {
      const box = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;

      box.value = 'Later.';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await rendered();

    act(() => root.querySelector<HTMLElement>('.new-session-head [data-action="back"]')!.click());
    await vi.waitFor(() => expect(history.state).toBeNull());
    await rendered();
    act(() => root.querySelector<HTMLElement>('[data-action="list-new-session"]')!.click());
    await flush();
    await rendered();
    expect([tiles(), root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value]).toEqual([['acme', 'contoso'], 'Later.']);
    page.close();
  });

  it("opens a pool ticket's start draft as a screen of its own, which Back discards", async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 375;

    const { page, source } = start();
    const listing = () => root.classList.contains('listing');
    const START = { id: 'start', label: 'Start', icon: 'play', group: 'main' as const, form: null };
    const open = async () => {
      act(() => root.querySelector<HTMLElement>('#list [data-action="pool-menu"]')!.click());
      await flush();
      act(() => root.querySelector<HTMLElement>('#list .row-menu [data-action="start-options"]')!.click());
      await flush();
      await flush();
    };

    source.emit('hello', { key: 'pk', groups: [listGroup('unstarted', [listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', actions: [START], main: 'Start', playbook: 'dev:fix' })])], scope: null });
    await rendered();
    await flush();
    await open();
    expect([listing(), root.querySelector('.new-session-head .title')?.textContent]).toEqual([false, 'Pool ticket']);
    act(() => {
      const box = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;

      box.value = 'Later.';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await rendered();

    act(() => root.querySelector<HTMLElement>('.new-session-head [data-action="back"]')!.click());
    await vi.waitFor(() => expect(listing()).toBe(true));
    // The draft went: its row is no longer drawn as the one shown.
    expect(root.querySelector('#list .row.selected')).toBeNull();
    await open();
    expect([listing(), root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value]).toEqual([false, '']);
    page.close();
  });

  it("leaves the document's scroll on Back to the page, not the browser's history", () => {
    history.scrollRestoration = 'auto';
    start();
    expect(history.scrollRestoration).toBe('manual');
  });

  it('goes back to the list on a phone with a swipe right over the conversation, as Back does, but not over a menu or from a wider page', async () => {
    history.replaceState(null, '', '#');
    vi.useFakeTimers();

    const { page, source } = start();
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    const main = root.querySelector<HTMLElement>('.main')!;
    let t = 0;
    const swipe = async (target: Element): Promise<void> => {
      for (const [type, x] of [['touchstart', 150], ['touchmove', 165], ['touchmove', 330]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });

        Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: 400 }] });
        t += 16;
        target.dispatchEvent(event);
        await rendered();
      }

      target.dispatchEvent(Object.defineProperty(new Event('touchend', { bubbles: true }), 'touches', { value: [] }));
      await rendered();
      vi.advanceTimersByTime(400);
      await rendered();
    };

    vi.spyOn(performance, 'now').mockImplementation(() => t);
    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);

    // With the header's dropdown open the swipe is the menu's, and the conversation stays.
    act(() => root.querySelector<HTMLElement>('.header .picker')!.click());
    await rendered();
    expect(root.querySelector('.menu, [role="menu"]')).not.toBeNull();
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(false);
    act(() => root.querySelector<HTMLElement>('.header .picker')!.click());
    await rendered();
    expect(root.querySelector('.menu, [role="menu"]')).toBeNull();

    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(true);
    expect(root.classList.contains('swiping')).toBe(false);
    expect(main.style.transform).toBe('');
    expect(document.activeElement).toBe(root.querySelector('[data-work-item="1"]'));

    // From tablet width the list is beside the conversation, and a swipe does nothing.
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    resizeTo(1024);
    await rendered();
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
    page.close();
  });

  it('leaves an iOS edge swipe to browser history before and after the conversation marker is cleared', async () => {
    history.replaceState(null, '', '#');
    const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');

    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' });
    onTestFinished(() => {
      if (userAgent === undefined) {
        Reflect.deleteProperty(navigator, 'userAgent');
      } else {
        Object.defineProperty(navigator, 'userAgent', userAgent);
      }
    });

    const { page, source } = start();
    const groups = [listGroup('progress', [listRow(1)])];

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(history.state).toEqual({ volantConversation: true });

    const target = root.querySelector<HTMLElement>('#panel .timeline')!;

    const drag = async (): Promise<void> => {
      for (const [type, x] of [['touchstart', 5], ['touchmove', 25], ['touchmove', 190]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });

        Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: 400 }] });
        target.dispatchEvent(event);
        await rendered();
        expect(event.defaultPrevented).toBe(false);
        expect(root.classList.contains('swiping')).toBe(false);
      }
    };

    await drag();
    history.replaceState(null, '', '#w=1');
    await drag();
    history.replaceState({ volantConversation: true }, '', '#w=1');

    expect(root.querySelector<HTMLElement>('.main')!.style.transform).toBe('');
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    history.back();
    await popped;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    const returned = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    history.forward();
    await returned;
    await rendered();
    page.close();
  });

it("makes a phone's conversation a history entry, which the browser's back leaves as Back does and its forward opens again", async () => {
    history.replaceState(null, '', '#');

    const { page, source } = start();
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    const entries = history.length;

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(history.length).toBe(entries + 1);
    expect(location.hash).toBe('#w=1');

    // Back, as Android's back button gives it: the list, on the selected row, and the list's entry is the list's address, so a reload shows it.
    let pop = popped();

    history.back();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('[data-work-item="1"]'));
    expect(location.hash).toBe('#list');
    // Forward opens the conversation again.
    pop = popped();
    history.forward();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);

    // The Back button takes the entry with it, so the browser's back from the list leaves the page as before.
    pop = popped();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();
    expect(location.hash).toBe('#list');

    // Another work item opened while the conversation shows replaces the entry rather than adding one.
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope: { ...scope, workItemId: 2, workItem: { ...scope.workItem!, workItemId: 2, title: 'Item 2' } }, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    const after = history.length;

    root.querySelector<HTMLElement>('#list .row[data-work-item="1"]')!.click();
    await rendered();
    expect(history.length).toBe(after);
    expect(location.hash).toBe('#w=1');

    // A row opened before Back's own step back lands keeps an entry of its own.
    pop = popped();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    expect(history.state).toEqual({ volantConversation: true });
    expect(location.hash).toBe('#w=2');
    page.close();
  });

it('steps back through history once for Back, select and Back in quick succession, and drops a refused row\'s entry, and keeps a reloaded conversation\'s entry', async () => {
    // The entries a phone's page made before the reload: the list's, and the conversation's over it.
    history.replaceState(null, '', '#list');
    history.pushState({ volantConversation: true }, '', '#w=1');

    const entries = history.length;

    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      const refused = refuse && url.endsWith('/select');

      return { status: refused ? 404 : 200, ok: true, json: async () => (refused ? { error: 'That work item is gone.' } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });
    let refuse = false;
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });
    const source = FakeSource.last!;
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];

    // A reload keeps the conversation's entry over the list's, adding none, so Back steps back to the list's.
    expect(history.state).toEqual({ volantConversation: true });
    expect(history.length).toBe(entries);
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const back = vi.spyOn(history, 'back');
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    let pop = popped();

    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    expect(back).toHaveBeenCalledOnce();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(location.hash).toBe('#list');
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    expect(history.state).toEqual({ volantConversation: true });

    pop = popped();

    // In one task, before Back's step back lands.
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    expect(back).toHaveBeenCalledTimes(2);
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();

    // A refused first open from the list shows why in its place; Back to the list takes its entry back with it.
    source.emit('hello', { key: 'pk2', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    refuse = true;
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    expect(history.state).toEqual({ volantConversation: true });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(root.querySelector('#panel .opening-why')?.textContent).toBe('That work item is gone.');
    pop = popped();
    root.querySelector<HTMLElement>('[data-action="open-back"]')!.click();
    await rendered();
    await pop;
    await rendered();
    expect(back).toHaveBeenCalledTimes(3);
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();
    back.mockRestore();
    page.close();
  });

it("stops dictation through Back's path when a phone's conversation is left by a swipe or the browser's back", async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 375;
    FakeDictation.on = true;
    onTestFinished(() => void (FakeDictation.on = false));

    const groups = [listGroup('progress', [listRow(1)])];
    const { page, source } = start();
    const open = async (): Promise<void> => {
      root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
      await rendered();
      await flush();
      source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
      await rendered();
      root.querySelector<HTMLElement>('.composer-mic button.mic')!.click();
      await rendered();
      FakeDictation.last!.listen();
    };
    const swipe = async (): Promise<void> => {
      const target = root.querySelector('#panel .timeline')!;

      for (const [type, x] of [['touchstart', 150], ['touchmove', 165], ['touchmove', 330]] as const) {
        target.dispatchEvent(Object.defineProperty(new Event(type, { bubbles: true, cancelable: true }), 'touches', { value: [{ clientX: x, clientY: 400 }] }));
        await rendered();
      }

      // The swipe goes Back's path, whose step back through history lands as a popstate after the conversation slides away.
      const landed = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      target.dispatchEvent(Object.defineProperty(new Event('touchend', { bubbles: true }), 'touches', { value: [] }));
      await rendered();
      await landed;
      await rendered();
      await vi.waitFor(() => expect(root.classList.contains('listing')).toBe(true), { timeout: 4_000 });
    };

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await open();
    await swipe();
    expect(root.classList.contains('listing')).toBe(true);
    expect(FakeDictation.last!.aborted).toBe(true);

    // The browser's back, as Android's back button gives it.
    await open();

    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    history.back();
    await popped;
    await rendered();
    await vi.waitFor(() => expect(root.classList.contains('listing')).toBe(true));
    expect(FakeDictation.last!.aborted).toBe(true);
    expect(FakeDictation.made.filter((one) => one.aborted)).toHaveLength(FakeDictation.made.length);
    page.close();
  });

  it('goes back to the list on a phone when the work item shown is deleted, from its menu or on another device, and selects none on a wider page', async () => {
    history.replaceState(null, '', '#');

    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      return { status: 200, ok: true, json: async () => (url.endsWith('/row-action') ? { done: true } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });
    const source = FakeSource.last!;
    const deleteAction = { id: 'delete' as const, label: 'Delete', icon: 'trash', group: 'asking' as const, form: pageForm('Delete gh 1?', 'Delete', { danger: true }) };
    const rows = [listRow(1, { title: 'Fix it', actions: [deleteAction] }), listRow(2), listRow(3)];
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    // Resolves on the `count`th popstate from now.
    const poppedTimes = (count: number) =>
      new Promise<void>((resolve) => {
        let seen = 0;
        const counted = () => {
          seen++;

          if (seen === count) {
            window.removeEventListener('popstate', counted);
            resolve();
          }
        };

        window.addEventListener('popstate', counted);
      });
    const shown = (workItemId: number) => ({ ...scope, workItemId, workItem: { ...scope.workItem, workItemId } });
    // What the server sends a page whose work item was deleted: no scope, and the list without it.
    const deleted = (...left: number[]) => {
      source.emit('scope', { scope: null });
      source.emit('hello', { key: 'pk', groups: [listGroup('progress', rows.filter((row) => left.includes(row.workItemId!)))], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    };

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', rows)], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', rows)], scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(history.state).toEqual({ volantConversation: true });

    // Delete from the work item's menu: once the server shows nothing, the list shows, and its entry goes as Back's does.
    act(() => root.querySelector<HTMLElement>('button.actions')!.click());
    await rendered();
    act(() => root.querySelector<HTMLElement>('.actions-menu [data-id="delete"]')!.click());
    await rendered();
    act(() => root.querySelector<HTMLElement>('.dialog [data-action="dialog-go"]')!.click());
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-action'))?.body).toMatchObject({ id: 'delete', workItemId: 1 });

    expect(localStorage.getItem('volant.route')).toMatch(/^#w=1/);

    let pop = popped();

    deleted(2, 3);
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();
    expect(location.hash).toBe('#list');
    // An installed app started again does not open it.
    expect(localStorage.getItem('volant.route')).toBeNull();

    // Forward stays on the list, opening nothing.
    const selects = () => posts.filter((post) => post.url.endsWith('/select')).length;
    const asked = selects();

    pop = popped();
    history.forward();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(location.hash).toBe('#list');
    expect(selects()).toBe(asked);

    // Deleted on another device while it shows under Server: the list shows once Server closes, its conversation's entry gone.
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', rows.slice(1))], scope: shown(2), sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    act(() => root.querySelector<HTMLElement>('[data-action="bottom-bar-task-manager"]')!.click());
    await flush();
    expect(history.state).toEqual({ volantView: 'task-manager' });
    deleted(3);
    await flush();
    expect(root.querySelector('.task-manager')).not.toBeNull();
    // Back closes Server onto the conversation's entry, which steps back again to the list's.
    const twice = poppedTimes(2);

    history.back();
    await twice;
    await rendered();
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();
    expect(location.hash).toBe('#list');
    const askedThen = selects();

    pop = popped();
    history.forward();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(selects()).toBe(askedThen);

    // Deleted on another device after Back: Forward to its conversation stays on the list too.
    history.back();
    await new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    root.querySelector<HTMLElement>('[data-work-item="3"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [rows[2]!])], scope: shown(3), sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    pop = popped();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    deleted();
    await flush();
    const askedBefore = selects();

    pop = popped();
    history.forward();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();
    expect(location.hash).toBe('#list');
    expect(selects()).toBe(askedBefore);

    // A wider page shows the list's empty state with no row selected and an address that names no work item, as at the start.
    resizeTo(1440);
    await rendered();
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(4)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="4"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(4)])], scope: shown(4), sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(location.hash).toMatch(/^#w=4/);
    deleted();
    await flush();
    await rendered();
    expect(root.querySelector('#panel .empty')?.textContent).toBe('No work item open.');
    expect(root.querySelector('#list .row.selected')).toBeNull();
    expect(location.hash).toBe('');
    page.close();
  });

  it('adds no history entry from tablet width, where the list stays beside the conversation', async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 1024;

    const { page, source } = start();
    const entries = history.length;

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    expect(history.length).toBe(entries);
    expect(location.hash).toBe('#w=1');
    page.close();
  });

  it("shows a refused open in the work item's place under its own title, with Try again and Back to the list", async () => {
    history.replaceState(null, '', '#');

    // Each select is refused when the test lets it answer.
    let answerSelect = (): void => {};
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.endsWith('/select')) {
        await new Promise<void>((resolve) => (answerSelect = resolve));
      }

      return { status: url.endsWith('/select') ? 404 : 200, ok: !url.endsWith('/select'), json: async () => (url.endsWith('/select') ? { error: 'That work item is gone.' } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });

    FakeSource.last!.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    // At once: its title and a placeholder.
    expect(root.querySelector('#head .opening-title')?.textContent).toBe('Item 1');
    expect(root.querySelector('#panel .opening-note')?.textContent).toContain('Opening…');
    answerSelect();
    await flush();
    await flush();
    expect(root.classList.contains('listing')).toBe(false);
    expect(root.querySelector('#head .opening-title')?.textContent).toBe('Item 1');
    expect(root.querySelector('#panel .opening-failed h3')?.textContent).toBe("This work item did not open");
    expect(root.querySelector('#panel .opening-why')?.textContent).toBe('That work item is gone.');
    expect(location.hash).toBe('#w=1');

    const selects = () => fetch.mock.calls.filter(([url]) => String(url).endsWith('/select')).length;

    // Not asked again until Try again.
    expect(selects()).toBe(1);
    root.querySelector<HTMLElement>('[data-action="open-retry"]')!.click();
    await rendered();
    expect(selects()).toBe(2);
    expect(root.querySelector('#panel .opening-note')).not.toBeNull();
    answerSelect();
    await flush();
    await flush();
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    root.querySelector<HTMLElement>('[data-action="open-back"]')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    // Back's step back through history lands on the list's entry, whose address is the phone's list.
    await popped;
    await rendered();
    expect(location.hash).toBe('#list');
    // The next select hides it.
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    expect(root.querySelector('#head .opening-title')?.textContent).toBe('Item 2');
    page.close();
  });

  it('keeps every column in its place while another work item opens and after its open fails, with a placeholder strip and the composer kept hidden', async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 1440;

    let refuse = false;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      const refused = refuse && url.endsWith('/select');

      return { status: refused ? 404 : 200, ok: !refused, json: async () => (refused ? { error: 'That work item is gone.' } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, importPlugin: importFakeDictation, now: () => 10_000 });
    const source = FakeSource.last!;
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    const composer = root.querySelector<HTMLElement>('#composer')!;
    const labels = (selector: string) => [...root.querySelectorAll(selector)].map((one) => one.textContent);
    const scope2 = { ...scope, workItemId: 2, scopeGen: 4, title: 'Item 2', workItem: { ...scope.workItem!, workItemId: 2, title: 'Item 2' } };

    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(composer.hidden).toBe(false);
    root.querySelector<HTMLElement>('#detail .panel-max')!.click();
    await rendered();
    expect(root.classList.contains('maximized')).toBe(true);
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    // The maximized column restores, so the placeholder shows.
    expect(root.classList.contains('maximized')).toBe(false);
    // At once: the column stays, its strip History and Console dimmed over a loading note, and the composer keeps its place, hidden by page.css.
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.classList.contains('item-opening')).toBe(true);
    expect(labels('#detail .detail-head .opening-tabs .tab')).toEqual(['Changes', 'Console']);
    expect(root.querySelector('#detail .detail-head .opening-tabs')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('#detail .detail-body .opening-side')?.textContent).toContain('Loading…');
    expect(root.querySelector('#head .opening-tabs')).toBeNull();
    expect(root.querySelector('#panel .opening-note')).not.toBeNull();
    expect(composer.hidden).toBe(false);
    // Its hello: the work item's own strip and status in the same column.
    source.emit('hello', { key: 'pk', groups, scope: scope2, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.classList.contains('item-opening')).toBe(false);
    expect(root.querySelector('#detail .opening-tabs')).toBeNull();
    expect(root.querySelector('#detail .detail-head .changes-tab')).not.toBeNull();
    expect(root.querySelector('#detail .detail-body .opening-side')).toBeNull();

    // Where the tabs fold into the conversation's, the placeholder strip is under its head; a refused open keeps it, and the column comes back
    // with no loading note when the page widens.
    resizeTo(1000);
    await rendered();
    refuse = true;
    act(() => root.querySelector<HTMLElement>('[data-action="tab-menu"]')!.click());
    await rendered();
    act(() => root.querySelector<HTMLElement>('.tab-menu [data-action="open-history"]')!.click());
    await rendered();
    expect(root.querySelector('#head [data-tab="history"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.classList.contains('off-conversation')).toBe(true);
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    // It opens on the Agent tab, so the composer keeps its place meanwhile.
    expect(root.classList.contains('off-conversation')).toBe(false);
    expect(labels('#head .opening-tabs .tab')).toEqual(['Agent', 'Changes', 'Console']);
    await flush();
    await flush();
    expect(root.querySelector('#panel .opening-failed')).not.toBeNull();
    expect(root.classList.contains('wide')).toBe(false);
    expect(labels('#head .opening-tabs .tab')).toEqual(['Agent', 'Changes', 'Console']);
    resizeTo(1440);
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(labels('#detail .detail-head .opening-tabs .tab')).toEqual(['Changes', 'Console']);
    expect(root.querySelector('#detail .detail-body')?.textContent).toBe('');
    expect(root.querySelector('#head .opening-tabs')).toBeNull();
    page.close();
  });

  it('opens and collapses a group from its header, keeping the focus on the header', async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)]), listGroup('done', [listRow(5)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const done = root.querySelector<HTMLElement>('[data-group="done"] .group-head')!;

    expect(root.querySelector('[data-work-item="5"]')).toBeNull();
    done.focus();
    await rendered();
    done.click();
    await rendered();
    expect(root.querySelector('[data-work-item="5"]')).not.toBeNull();
    expect(done.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(done);
    root.querySelector<HTMLElement>('[data-group="progress"] .group-head')!.click();
    await rendered();
    // The selected row stays in its collapsed group.
    expect([...root.querySelectorAll('[data-group="progress"] .row')].map((row) => row.getAttribute('data-work-item'))).toEqual(['1']);
    done.click();
    await rendered();
    expect(root.querySelector('[data-work-item="5"]')).toBeNull();
    page.close();
  });

  it("keeps each group's open or closed choice across a reload, and a band's only until then", async () => {
    const groups = [listGroup('progress', [listRow(1)]), listGroup('snoozed', [listRow(4)]), listGroup('done', [listRow(5, { band: 'Today' }), listRow(6, { band: 'Two weeks ago' })])];
    const first = start();

    first.source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-group="done"] .group-head')!.click();
    await rendered();
    root.querySelector<HTMLElement>('[data-group="progress"] .group-head')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.band-head[data-band="done:Two weeks ago"]')!.click();
    await rendered();
    expect(root.querySelector('[data-work-item="6"]')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem('volant.groups')!)).toEqual({ done: true, progress: false });
    first.page.close();

    const second = start();

    second.source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    const open = () => [...root.querySelectorAll('.group-head')].map((head) => [head.getAttribute('data-group'), head.getAttribute('aria-expanded')]);

    expect(open()).toEqual([['progress', 'false'], ['snoozed', 'false'], ['done', 'true']]);
    // The band the operator opened starts closed again after the reload.
    expect(root.querySelector('[data-work-item="6"]')).toBeNull();
    expect(root.querySelector('[data-work-item="5"]')).not.toBeNull();
    second.page.close();
    // A kept value that does not read leaves the defaults.
    expect(collapsedGroups('not json')).toEqual(new Set(['done', 'snoozed']));
    expect(collapsedGroups('["done"]')).toEqual(new Set(['done', 'snoozed']));
    expect(collapsedGroups('{"snoozed":true,"review":false,"done":"yes"}')).toEqual(new Set(['done', 'review']));
  });

  it('sends the composer\'s text to the session it shows, with its scope generation and launch, and keeps a draft per work item', async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    expect(input.disabled).toBe(false);
    // The same short placeholder in every conversation, not its title.
    expect(input.placeholder).toBe('Message…');
    input.value = 'hello there';
    input.dispatchEvent(new Event('input'));
    await rendered();
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 1: 'hello there' });
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await rendered();
    await flush();

    const sent = posts.find((post) => post.url.endsWith('/send'));

    expect(sent?.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, sessionId: 's', launch: 'L', text: 'hello there' });
    await flush();
    expect(input.value).toBe('');
    expect(localStorage.getItem('volant.drafts')).toBe('{}');
    page.close();
  });

  it('disables the composer for a session it cannot talk to, its placeholder saying why, with no note above', async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session({ conversation: 'none', state: 'ended', reason: 'The session never started.' })], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    expect(input.disabled).toBe(true);
    expect(root.querySelector('.session-note')).toBeNull();
    expect(input.placeholder).toBe('The session never started.');
    page.close();
  });

  it('keeps a draft out of the box while its session takes no message, so the placeholder says why, and shows it again when it does', async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    input.value = 'Kept words';
    input.dispatchEvent(new Event('input'));
    await rendered();
    source.emit('session', { session: session({ conversation: 'none', state: 'ended', reason: 'The session never started.' }) });
    await rendered();
    expect([input.disabled, input.value, input.placeholder]).toEqual([true, '', 'The session never started.']);
    source.emit('session', { session: session() });
    await rendered();
    expect([input.disabled, input.value]).toEqual([false, 'Kept words']);
    page.close();
  });
});
