import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { LINK_ANSWER_MS } from '../tabs/linksFeature.js';
import { rendered } from './rendered.js';
import { showToast } from '../shell/toast.js';
import { message, reply, session, scope, listRow, listGroup, artifact, extensionHost, FakeSource, GITHUB_HEADER, HARNESSES, serverAnswer } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { BACKOFF_MS, JITTER } from '../connection/connection.js';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    // The list rows' commands answer as the server's do.
    answers = { '/row-open': { status: 200, body: { opened: true } }, '/pool-action': { status: 200, body: { done: true } } };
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

  const start = (loadDiagrams: () => Promise<boolean> = async () => false) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };
  const click = async (selector: string) => {
  act(() => root.querySelector<HTMLElement>(selector)!.click());
  await rendered();
};
  /** The messages of `sent` about the extension's tab group, without those about embedded tabs. */
  const groupMessages = (sent: ReadonlyArray<Record<string, unknown>>) => sent.filter((one) => one['type'] === 'links' || one['type'] === 'open');
  /** The panel's text as read: a folded reply's fade is only a glimpse, hidden from screen readers. */
  const shownText = () => {
    const panel = root.querySelector('#panel')!.cloneNode(true) as Element;

    panel.querySelectorAll('.reply-fade-text').forEach((glimpse) => glimpse.remove());
    return panel.textContent;
  };
  const hello = async (source: FakeSource, patch: Record<string, unknown> = {}) =>
    {
  source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port? {#port}\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', stale: null }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, header: { ...GITHUB_HEADER, harnesses: HARNESSES }, ...patch });
  await rendered();
};

  it("shows a needs-you alert as this device's switches in the bell say: the toast and chime by default, a notification once turned on", async () => {
    const notices: FakeNotice[] = [];
    const asked = vi.fn(async () => 'denied');

    class FakeNotice {
      static permission = 'default';
      static requestPermission = asked;
      onclick: (() => void) | null = null;
      closed = false;

      constructor(
        readonly title: string,
        readonly options: NotificationOptions,
      ) {
        notices.push(this);
      }

      close(): void {
        this.closed = true;
      }
    }

    const oscillators = vi.fn();

    vi.stubGlobal('Notification', FakeNotice);
    vi.stubGlobal(
      'AudioContext',
      class {
        currentTime = 0;
        destination = {};
        createOscillator = () => {
          const one = { frequency: { value: 0 }, connect: (next: unknown) => next, start: () => {}, stop: () => oscillators(one.frequency.value) };

          return one;
        };
        createGain = () => ({ gain: { setValueAtTime: () => {}, linearRampToValueAtTime: () => {} }, connect: (next: unknown) => next });
        close = async () => {};
      },
    );
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const { page, source } = start();
    const needs = async (workItemId: number, message: string) => {
      source.emit('needs', { items: [{ workItemId, message }] });
      await rendered();
    };
    const switchOf = (key: string) => root.querySelector<HTMLInputElement>(`[data-key="alerts-${key}"] input`)!;

    await hello(source);
    await flush();
    // By default: the toast and the chime, and no notification, though the browser would allow one.
    FakeNotice.permission = 'granted';
    await needs(2, 'Volant Code: Side — Review, then approve');
    expect(root.querySelector('.toast.toast-default .toast-text')?.textContent).toBe('Side — Review, then approve');
    expect(oscillators.mock.calls).toEqual([[880], [1320]]);
    expect(notices).toEqual([]);

    // The bell shows with no notice, and its panel ends with this device's switches.
    await click('.notice-bell');
    expect(root.querySelector('.notice-empty')?.textContent).toBe('No notices');
    expect([...root.querySelectorAll('.notice-switch')].map((row) => [row.querySelector('.notice-switch-text')!.textContent, row.querySelector('input')!.checked])).toEqual([
      ['In-app alerts', true],
      ['Alert sound', true],
      ['Notifications', false],
    ]);

    // A browser that refuses: the switch stays off and says why.
    FakeNotice.permission = 'default';
    act(() => switchOf('notify').click());
    await flush();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(switchOf('notify').checked).toBe(false);
    expect(root.querySelector('[data-key="alerts-notify"] .notice-switch-help')?.textContent).toBe('The browser blocks notifications. Allow notifications in the browser\'s settings for this site.');

    // Allowed: on, kept on the device; a notification per work item, whose click shows it.
    FakeNotice.permission = 'default';
    asked.mockImplementation(async () => ((FakeNotice.permission = 'granted'), 'granted'));
    act(() => switchOf('notify').click());
    await flush();
    expect(switchOf('notify').checked).toBe(true);
    expect(JSON.parse(localStorage.getItem('volant.alerts')!)).toEqual({ inApp: true, sound: true, notify: true });
    act(() => switchOf('inApp').click());
    act(() => switchOf('sound').click());
    await rendered();
    oscillators.mockClear();
    await needs(1, 'Volant Code: Fix it — Answer a question');
    expect(notices.map((one) => [one.title, one.options])).toEqual([['Volant Code', { body: 'Fix it — Answer a question', tag: 'volant-needs-1', silent: true, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png' }]]);
    expect(root.querySelector('.toast.toast-default .toast-text')?.textContent).not.toBe('Fix it — Answer a question');
    expect(oscillators).not.toHaveBeenCalled();
    notices[0]!.onclick!();
    expect(focus).toHaveBeenCalled();
    expect(notices[0]!.closed).toBe(true);
    expect(location.hash).toBe('#w=1');

    // Permission taken back: the switch shows off, and with in-app alerts off nothing shows or sounds.
    const panel = async (open: boolean) => {
      if ((root.querySelector('.notice-panel') !== null) !== open) await click('.notice-bell');
    };

    await panel(true);
    act(() => switchOf('sound').click());
    FakeNotice.permission = 'default';
    await panel(false);
    await panel(true);
    expect(switchOf('notify').checked).toBe(false);
    notices.length = 0;
    oscillators.mockClear();
    await needs(3, 'Volant Code: Third — Review, then approve');
    expect(notices).toEqual([]);
    expect(oscillators).not.toHaveBeenCalled();

    // A browser with no `new Notification`, as a phone's, shows it through the service worker, whose click opens the work item's address.
    const shown = vi.fn(async () => {});

    FakeNotice.permission = 'granted';
    vi.stubGlobal('Notification', class extends FakeNotice {
      constructor(title: string, options: NotificationOptions) {
        super(title, options);
        throw new TypeError('Illegal constructor');
      }
    });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ showNotification: shown }) } });
    onTestFinished(() => void Reflect.deleteProperty(navigator, 'serviceWorker'));
    await needs(4, 'Volant Code: Fourth — Review, then approve');
    await flush();
    expect(shown).toHaveBeenCalledWith('Volant Code', { body: 'Fourth — Review, then approve', tag: 'volant-needs-4', silent: true, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', data: { url: `${location.origin}${location.pathname}#w=4` } });
    page.close();
    vi.unstubAllGlobals();
  });

  it("skips the needs-you alert, its notification and chime, for the work item whose conversation shows", async () => {
    const notices: string[] = [];
    const oscillators = vi.fn();

    vi.stubGlobal('Notification', class {
      static permission = 'granted';
      constructor(_title: string, options: NotificationOptions) {
        notices.push(options.tag!);
      }
    });
    vi.stubGlobal('AudioContext', class {
      currentTime = 0;
      destination = {};
      createOscillator = () => ({ frequency: { value: 0 }, connect: (next: unknown) => next, start: () => {}, stop: () => oscillators() });
      createGain = () => ({ gain: { setValueAtTime: () => {}, linearRampToValueAtTime: () => {} }, connect: (next: unknown) => next });
      close = async () => {};
    });
    localStorage.setItem('volant.alerts', JSON.stringify({ inApp: true, sound: true, notify: true }));
    const { page, source } = start();
    const toastText = () => [...root.querySelectorAll('.toast:not(.leaving) .toast-text')].map((one) => one.textContent);
    const needs = async (...items: Array<[number, string]>) => {
      source.emit('needs', { items: items.map(([workItemId, message]) => ({ workItemId, message })) });
      await rendered();
    };
    const reset = () => {
      act(() => root.querySelectorAll<HTMLElement>('.toast [data-action="toast-dismiss"]').forEach((one) => one.click()));
      notices.length = 0;
      oscillators.mockClear();
    };

    await hello(source, { items: [message('m1', 1), reply('r1', 2, { opening: 'Before: ![Shot](./shot.png)' })] });
    await click('#list .row[data-row="item:1"]');
    await flush();
    // Work item 1's conversation shows: its card is the alert.
    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual([]);
    expect(notices).toEqual([]);
    expect(oscillators).not.toHaveBeenCalled();

    // Another work item, alone or with the shown one last: the other's alert, notification and chime.
    await needs([2, 'Volant Code: Side — Review, then approve'], [1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual(['Side — Review, then approve']);
    expect(notices).toEqual(['volant-needs-2']);
    expect(oscillators).toHaveBeenCalled();
    reset();

    // The page hidden: the conversation is not seen, so the alert comes.
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual(['Fix it — Allow a command']);
    expect(notices).toEqual(['volant-needs-1']);
    hidden.mockRestore();
    reset();

    // Another tab where the tabs fold into the conversation's: the alert comes; back on the conversation's tab it does not.
    await click('[data-tab="files"]');
    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual(['Fix it — Allow a command']);
    reset();
    await click('[data-tab="conversation"]');
    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual([]);

    // An earlier session shown: the current session's request is not in view, so the alert comes.
    source.emit('scope', { scope: { ...scope, scopeGen: 4, sessionId: 's0', earlier: true } });
    await rendered();
    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual(['Fix it — Allow a command']);
    reset();
    source.emit('scope', { scope: { ...scope, scopeGen: 5 } });
    await rendered();
    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual([]);

    // A picture open over the conversation: the alert comes.
    reset();
    await click('li.reply img[alt="Shot"]');
    expect(root.querySelector('#lightbox > .lightbox')).not.toBeNull();
    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual(['Fix it — Allow a command']);
    await click('#lightbox .lightbox-button.close');
    reset();

    // Settings over the conversation: the alert comes.
    await click('.icon-strip [data-action="icon-strip-settings"]');
    await needs([1, 'Volant Code: Fix it — Allow a command']);
    expect(toastText()).toEqual(['Fix it — Allow a command']);
    page.close();
    vi.unstubAllGlobals();
  });

  it('asks the server to open a link in the default browser when installed as an app, and shows its refusal', async () => {
    const { page, source, opened } = start();
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }, { label: 'Bad', url: 'file:///C:/x', kind: 'url' as const, badge: 'Bad', glyph: '\u{eb15}', color: null, mentioned: false }];

    installed = true;
    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    posts = [];
    await click('button.actions');
    await click('.actions-menu [data-link="0"]');
    await flush();
    expect(opened).toEqual([]);
    expect(posts.map((post) => post.url)).toEqual(['/v1/conversation/row-open']);
    // The server gets the row's own URL, unmarked, and checks it against the row itself.
    expect(posts[0]!.body).toMatchObject({ pageKey: 'pk', workItemId: 1, url: 'https://github.com/o/r/pull/5' });

    answers['/row-open'] = { status: 409, body: { error: 'The work item no longer links to this.' } };
    await click('button.actions');
    await click('.actions-menu [data-link="0"]');
    await flush();
    await flush();
    expect(root.querySelector('.toast.toast-danger .toast-text')!.textContent).toBe('The work item no longer links to this.');

    // A link the page opens in its normal form still goes to the server as the row gives it.
    answers['/row-open'] = { status: 200, body: { opened: true } };
    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links: [{ ...links[0]!, url: 'HTTPS://Example.com' }] })])] });
    posts = [];
    await click('button.actions');
    await click('.actions-menu [data-link="0"]');
    await flush();
    expect(posts.map((post) => [post.url, post.body['url']])).toEqual([['/v1/conversation/row-open', 'HTTPS://Example.com']]);
    page.close();
  });

  it("opens a link in the device's own browser from an installed page on another device, which the server would open on the computer", async () => {
    const opened: string[] = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, openUrl: (url) => opened.push(url), standalone: () => true, local: false });
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }];

    await hello(FakeSource.last!, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    // The computer's pane is paired, which a page on another device leaves aside: its pills open their links.
    FakeSource.last!.emit('pane', { pane: { enabled: true, extension: 'paired', extensionId: 'ext', marker: null, shown: false, error: null } });
    await rendered();
    posts = [];
    await click('button.actions');
    await click('.actions-menu [data-link="0"]');
    await click('#list [data-work-item="1"] .row-link.link.pr');
    await flush();
    expect(posts.map((post) => post.url)).not.toContain('/v1/conversation/row-open');
    expect(opened).toEqual(['https://github.com/o/r/pull/5', 'https://github.com/o/r/pull/5']);
    page.close();

    // Left to the browser, the link opens in a new tab without an opener or referrer.
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const own = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, standalone: () => true, local: false });

    await hello(FakeSource.last!, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    await click('button.actions');
    await click('.actions-menu [data-link="0"]');
    await flush();
    expect(open).toHaveBeenCalledWith('https://github.com/o/r/pull/5', '_blank', 'noopener,noreferrer');
    own.close();
  });

  it("opens a row's links and pills in the extension's tab group on another device while embedded tabs are on in its host, and in a new tab once the extension no longer answers", async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    const opened: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    let installedExtension = true;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    const toExtension = async (_id: string, message: Record<string, unknown>) => (sent.push(message), installedExtension ? (message['type'] === 'links' ? { links: true } : { opened: true }) : null);
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, openUrl: (url) => opened.push(url), standalone: () => true, local: false, toExtension });
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }];

    await flush();
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1', links })])] });
    posts = [];
    await click('button.actions');
    await click('.actions-menu [data-link="ticket"]');
    await click('#list [data-work-item="1"] .row-link.link.pr');
    await flush();
    expect(groupMessages(sent)).toEqual([{ type: 'links' }, { type: 'open', url: 'https://github.com/o/r/issues/1', until: 10_000 + LINK_ANSWER_MS - 500 }, { type: 'open', url: 'https://github.com/o/r/pull/5', until: 10_000 + LINK_ANSWER_MS - 500 }]);
    expect(opened).toEqual([]);
    expect(posts.map((post) => post.url)).not.toContain('/v1/conversation/row-open');

    // The extension was removed: the open falls back to a new tab, and once the page shows again it no longer asks the extension.
    installedExtension = false;
    await click('#list [data-work-item="1"] .row-link.link.pr');
    await flush();
    expect(opened).toEqual(['https://github.com/o/r/pull/5']);
    document.dispatchEvent(new Event('visibilitychange'));
    await rendered();
    await flush();
    sent.length = 0;
    await click('#list [data-work-item="1"] .row-link.link.pr');
    await flush();
    expect(groupMessages(sent)).toEqual([]);
    expect(opened).toEqual(['https://github.com/o/r/pull/5', 'https://github.com/o/r/pull/5']);
    page.close();
  });

  it('opens the link in a new tab when the extension does not answer in time, and opens tabs itself until the extension answers the next probe', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const opened: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    // The extension answers the probe but never an open.
    const toExtension = (_id: string, message: Record<string, unknown>) => (sent.push(message), message['type'] === 'links' ? Promise.resolve({ links: true }) : new Promise<unknown>(() => {}));
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, openUrl: (url) => opened.push(url), standalone: () => false, local: false, toExtension });
    const links = [{ label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false }];
    const turn = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };

    await turn();
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links })])] });
    await click('#list [data-work-item="1"] .row-link.link.pr');
    await turn();
    vi.advanceTimersByTime(LINK_ANSWER_MS - 1);
    expect(opened).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opened).toEqual(['https://github.com/o/r/pull/5']);
    // The next link opens at once, without asking the extension.
    sent.length = 0;
    await click('#list [data-work-item="1"] .row-link.link.pr');
    expect(groupMessages(sent)).toEqual([]);
    expect(opened).toEqual(['https://github.com/o/r/pull/5', 'https://github.com/o/r/pull/5']);
    // Once it answers the probe again, links go to it.
    document.dispatchEvent(new Event('visibilitychange'));
    await rendered();
    await turn();
    await click('#list [data-work-item="1"] .row-link.link.pr');
    expect(groupMessages(sent).at(-1)).toEqual({ type: 'open', url: 'https://github.com/o/r/pull/5', until: 10_000 + LINK_ANSWER_MS - 500 });
    page.close();
  });

  it.each([
    { hosted: false, enabled: false },
    { hosted: true, enabled: false },
    { hosted: false, enabled: true },
  ])("opens no link unasked while embedded tabs are off or the page is outside the extension's host, and opens a clicked one in a new browser tab, never in the extension's tab group (%o)", async ({ hosted, enabled }) => {
    if (hosted) vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    const opened: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    const issue = 'https://github.com/o/r/issues/1';
    const docs = 'https://example.com/docs';
    const pr = { label: 'PR #5', url: 'https://github.com/o/r/pull/5', kind: 'pr' as const, badge: '5', glyph: '\u{ea64}', color: null, mentioned: false };
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
    // An extension that would group and embed every link it is asked to.
    const toExtension = async (_id: string, message: Record<string, unknown>) => (sent.push(message), message['type'] === 'links' ? { links: true } : message['type'] === 'open' ? { opened: true } : { ok: true });

    // A reload on a link tab's route.
    history.replaceState(null, '', `#w=1&t=link&u=${encodeURIComponent(docs)}`);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, openUrl: (url) => opened.push(url), standalone: () => false, local: false, toExtension });
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it', url: issue, links: [pr] }), listRow(2, { title: 'Side', url: 'https://github.com/o/r/issues/2' })])];

    await flush();
    await hello(FakeSource.last!, { settings: { iframeBrowser: enabled }, groups, items: [reply('r1', 2, { opening: `See the [Guide](${docs}).` })] });
    await flush();
    // A session reports another link, and another work item is chosen.
    FakeSource.last!.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', url: issue, links: [pr, { ...pr, label: 'Docs', url: docs, kind: 'url' as const }] }), listRow(2, { title: 'Side', url: 'https://github.com/o/r/issues/2' })])] });
    await flush();
    await click('#list [data-work-item="2"]');
    await hello(FakeSource.last!, { settings: { iframeBrowser: enabled }, groups, scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    await flush();
    await click('#list [data-work-item="1"]');
    await hello(FakeSource.last!, { settings: { iframeBrowser: enabled }, groups, scope: { ...scope, scopeGen: 5 }, items: [reply('r1', 2, { opening: `See the [Guide](${docs}).` })] });
    await flush();
    expect(opened).toEqual([]);
    expect(sent.filter((one) => one['type'] !== 'links')).toEqual([]);
    expect(root.querySelector('[data-side="browser"]')).toBeNull();
    expect(root.textContent).not.toContain('Get the browser extension');

    // A row's pill and its ticket in the actions menu open in new browser tabs.
    await click('#list [data-work-item="1"] .row-link.link.pr');
    await click('button.actions');
    await click('.actions-menu [data-link="ticket"]');
    await flush();
    expect(opened).toEqual([pr.url, issue]);

    // A reply's link is left to the browser, which opens it in a new tab.
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });

    root.querySelector<HTMLElement>(`#panel .timeline a[href="${docs}"]`)!.dispatchEvent(event);
    await flush();
    expect(event.defaultPrevented).toBe(false);
    expect(sent.filter((one) => one['type'] !== 'links')).toEqual([]);
    expect(posts.map((post) => post.url)).not.toContain('/v1/conversation/row-open');
    page.close();
  });

  it("lists Open ticket and each link in the actions menu, more than two in an Open link submenu, a long label cut with its whole text in the tooltip", async () => {
    const { page, source, opened } = start();
    const link = (label: string, url: string) => ({ label, url, kind: 'url' as const, badge: label, glyph: '\u{eb15}', color: null, mentioned: false });
    const long = 'A link label that a session reported which runs far past the limit';

    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1', links: [link('PR #5', 'https://github.com/o/r/pull/5'), link(long, 'https://example.test/long')] })])] });
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open ticket', 'Open PR #5', `Open ${long.slice(0, 42).trimEnd()}…`]);
    expect(root.querySelector('.actions-menu [data-link="1"]')!.getAttribute('data-tip')).toBe(`Open ${long}`);
    await click('.actions-menu [data-link="ticket"]');
    expect(opened).toEqual(['https://github.com/o/r/issues/1']);
    expect(root.querySelector('.actions-menu')).toBeNull();

    source.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Fix it', links: [link('One', 'https://example.test/1'), link('Two', 'https://example.test/2'), link('Three', 'https://example.test/3')] })])] });
    await rendered();
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open link']);
    await click('.actions-menu [data-action="link-menu"]');
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open link', 'One', 'Two', 'Three']);
    expect(root.querySelector('.actions-menu [data-action="link-menu"]')!.getAttribute('aria-expanded')).toBe('true');
    await click('.actions-menu [data-link="2"]');
    expect(opened.at(-1)).toBe('https://example.test/3');
    // The submenu starts closed the next time the menu opens.
    await click('button.actions');
    expect(root.querySelectorAll('.actions-menu .submenu-row')).toHaveLength(0);
    page.close();
  });

  it("shows a session's permission prompt from its screen under its harness's title while it waits, and presses the option clicked for that prompt", async () => {
    const { page, source } = start();
    const prompt = { id: 'p1', lines: [' Bash command', ' echo hi', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel'], options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }], next: false };

    answers['/prompt-key'] = { status: 200, body: { done: true } };
    answers['/prompt'] = { status: 200, body: { prompt } };
    await hello(source, { sessions: [session({ harness: 'claude', state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude wants to run a command' }] })] });
    await flush();
    await flush();
    expect(posts.find((post) => post.url.endsWith('/prompt'))?.body).toMatchObject({ sessionId: 's', scopeGen: 3 });
    expect(root.querySelector('.prompt-screen')!.textContent).toContain('Do you want to proceed?');
    expect([...root.querySelectorAll('.prompt-card [data-prompt-key]')].map((button) => button.textContent)).toEqual(['1 Yes', '2 No', 'Cancel (Esc)']);
    expect(root.querySelector('.prompt-card')!.getAttribute('aria-label')).toBe('Claude wants to run a command');
    expect(root.querySelector('.prompt-card .request-title')!.textContent).toContain('Claude wants to run a command');
    // The card says who asks, so no row above it repeats that.
    expect(root.querySelector('.working')).toBeNull();

    await click('.prompt-card [data-prompt-key="2"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/prompt-key'))?.body).toMatchObject({ sessionId: 's', launch: 'L', prompt: 'p1', key: '2' });

    // Once the session works again the card goes.
    source.emit('session', { session: session({ state: 'running' }) });
    await rendered();
    await flush();
    expect(root.querySelector('.prompt-card')).toBeNull();
    page.close();
  });

  it("gives a prompt that replaces the one answered buttons of its own, which show nothing and take a press", async () => {
    const { page, source } = start();
    const prompt = { id: 'p1', lines: ['Proceed?'], options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }], next: false };
    const one = () => root.querySelector<HTMLButtonElement>('.prompt-card [data-prompt-key="1"]')!;

    answers['/prompt-key'] = { status: 200, body: { done: true } };
    answers['/prompt'] = { status: 200, body: { prompt } };
    await hello(source, { sessions: [session({ harness: 'claude', state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude wants to run a command' }] })] });
    await flush();
    await flush();

    const pressed = one();
    let release = (): void => {};

    // The screen moves on, as the poll reads, before the first press is answered.
    answers['/prompt-key'] = { status: 200, body: { done: true }, wait: new Promise<void>((done) => (release = done)) };
    answers['/prompt'] = { status: 200, body: { prompt: { ...prompt, id: 'p9' } } };
    await click('.prompt-card [data-prompt-key="1"]');
    expect(one().disabled).toBe(true);
    await vi.waitFor(() => expect(one()).not.toBe(pressed), 3_000);
    expect(one().disabled).toBe(false);
    await click('.prompt-card [data-prompt-key="1"]');
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/prompt-key')).map((post) => post.body['prompt'])).toEqual(['p1', 'p9']);
    release();
    page.close();
  });

  it("shows a start prompt, such as folder trust, from the screen with a button per option", async () => {
    const { page, source } = start();
    const prompt = { id: 'p2', lines: [' Accessing workspace:', ' ❯ No, exit', '   Yes, I trust this folder', ' Enter to confirm · Esc to cancel'], options: [{ key: '1', label: 'No, exit', selected: true }, { key: '2', label: 'Yes, I trust this folder', selected: false }], next: false };

    answers['/prompt-key'] = { status: 200, body: { done: true } };
    answers['/prompt'] = { status: 200, body: { prompt } };
    await hello(source, { sessions: [session({ harness: 'claude', state: 'waiting', waitingFor: 'start-prompt', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] })] });
    await flush();
    await flush();
    expect([...root.querySelectorAll('.prompt-card [data-prompt-key]')].map((button) => button.textContent)).toEqual(['1 No, exit', '2 Yes, I trust this folder', 'Cancel (Esc)']);
    // The card says who asks, so no row above it repeats that.
    expect(root.querySelector('.working')).toBeNull();

    await click('.prompt-card [data-prompt-key="2"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/prompt-key'))?.body).toMatchObject({ sessionId: 's', launch: 'L', prompt: 'p2', key: '2' });
    page.close();
  });

  it("reads no screen for a waiting session whose harness sends no terminal prompt, and names the harness that asks in its terminal", async () => {
    const { page, source } = start();

    answers['/prompt'] = { status: 200, body: { prompt: { id: 'p3', lines: [' Do you want to proceed?'], options: [{ key: '1', label: 'Yes', selected: true }], next: false } } };
    await hello(source, { sessions: [session({ harness: 'claude', state: 'waiting', waitingFor: 'permission' })] });
    await flush();
    await flush();
    expect(posts.filter((post) => post.url.endsWith('/prompt'))).toEqual([]);
    expect(root.querySelector('.prompt-card')).toBeNull();
    expect(root.querySelector('.working-detail')!.textContent).toBe('Claude waits for an answer in the terminal.');

    source.emit('session', { session: session({ harness: 'codex', state: 'waiting', waitingFor: 'permission' }) });
    await rendered();
    await flush();
    expect(root.querySelector('.working-detail')!.textContent).toBe('Codex waits for an answer in the terminal.');
    page.close();
  });

  it("opens New session in this work item… as an empty draft in the shown work item, starting nothing until its first message is sent", async () => {
    const { page, source } = start();
    const input = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;
    const typed = async (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event('input'));
      await rendered();
    };
    const draftPosts = () => posts.filter((post) => post.url.endsWith('/page-session'));

    answers[HARNESS_LIST.path] = { status: 200, body: { defaultHarness: 'codex', harnesses: HARNESSES, installed: ['claude', 'codex'], models: { claude: '', codex: '' }, modelChoices: { claude: [], codex: [] }, modes: { claude: null, codex: null } } };
    answers['/page-session'] = { status: 200, body: { workItemId: 1, sessionId: 's2' } };
    await hello(source, { sessions: [session({ harness: 'claude' })] });
    await typed('The work item draft');
    await click('[data-action="picker"]');
    expect([...root.querySelectorAll('.conversation-menu .menu-row')].map((row) => row.textContent)).toEqual(['Fix itIdle', 'New session in this work item…']);
    await click('[data-action="new-conversation"]');
    await flush();

    // An empty draft in the same work item, its composer focused; nothing is made.
    expect(root.querySelector('.conversation-menu')).toBeNull();
    expect(root.querySelector('button.picker .title')!.textContent).toBe('Fix it');
    expect(root.querySelector('button.picker .picker-detail')!.textContent).toBe('New session');
    expect(root.querySelector('#composer .composer[data-draft-kind="reply"]')).toBeNull();
    expect(root.querySelector('button.picker')!.getAttribute('data-tip')).toBe('Fix it');
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(draftPosts()).toEqual([]);

    // Dictation for the session shown never fills the draft, which is no session's.
    source.emit('draft', { text: 'spoken words', sessionId: 's' });
    await rendered();
    expect(input.value).toBe('');

    // Choosing the session shown in the dropdown leaves it at once while its box is empty.
    await click('[data-action="picker"]');
    await click('.conversation-menu [data-action="select"]');
    await flush();
    expect(root.querySelector('.composer[data-draft-kind="new-session"]')).toBeNull();
    expect(input.value).toBe('The work item draft');
    expect(root.querySelector('#composer .composer[data-draft-kind="reply"]')).not.toBeNull();

    // Another work item chosen while it holds a message asks first; Keep stays in the draft, and Discard leaves it, starting nothing, and
    // opens that work item.
    await click('[data-action="picker"]');
    await click('[data-action="new-conversation"]');
    await flush();
    await typed('Never sent');
    await click('#list [data-work-item="2"]');
    expect(root.querySelector('[role="alertdialog"]')!.textContent).toContain("Discard the new session's first message?");
    await click('[data-action="leave-keep"]');
    expect(root.querySelector('[role="alertdialog"]')).toBeNull();
    expect(root.querySelector('.composer[data-draft-kind="new-session"]')).not.toBeNull();
    expect(input.value).toBe('Never sent');
    await click('#list [data-work-item="2"]');
    await click('[data-action="leave-discard"]');
    await flush();
    expect(root.querySelector('[role="alertdialog"]')).toBeNull();
    expect(root.querySelector('.composer[data-draft-kind="new-session"]')).toBeNull();
    expect(draftPosts()).toEqual([]);
    await click('#list [data-work-item="1"]');
    await flush();
    // The server shows it again, as it was last asked for the other.
    await hello(source, { sessions: [session({ harness: 'claude' })] });
    await flush();

    // Sent: the server starts the session with the message and shows it; the draft goes and the work item's own draft comes back.
    await click('[data-action="picker"]');
    await click('[data-action="new-conversation"]');
    await flush();
    await typed('First message');
    await click('button.send');
    await flush();
    await flush();
    expect(draftPosts().map((post) => post.body)).toMatchObject([{ pageKey: 'pk', scopeGen: 3, harness: 'claude', text: 'First message' }]);
    expect(root.querySelector('.composer[data-draft-kind="new-session"]')).toBeNull();
    expect(root.querySelector('#panel .new-draft')).toBeNull();
    expect(input.value).toBe('The work item draft');
    page.close();
  });

  it("opens every work item on the Agent tab in the phone's layout, whatever tab it kept or the column would show, and keeps a tab chosen until another work item opens", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#');
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    let refuse = false;
    const answer = (url: string) => (refuse && url.endsWith('/select') ? 409 : 200);
    const open = () => startPage(root, { linkKinds: LINK_KINDS, fetch: (async (url: string, init?: { body?: string }) => (posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) }), { status: answer(url), ok: answer(url) === 200, json: async () => (answer(url) === 200 ? serverAnswer(url, init) : { error: 'That work item is gone.' }), text: async () => '' })) as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, standalone: () => true, toExtension: async () => ({ ok: true }) });
    let page = open();
    let source = FakeSource.last!;
    const shown = () => root.querySelector<HTMLElement>('#head [role="tab"][aria-selected="true"]')?.dataset['tab'];
    // History shows only on request, from the header's menu.
    const openHistory = async () => {
      await click('#head [data-action="tab-menu"]');
      await click('.tab-menu [data-action="open-history"]');
    };
    const paired = { enabled: true, extension: 'paired', extensionId: 'ext', marker: null, shown: false, error: null };
    const rows = [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1' }), listRow(2, { title: 'Side', url: 'https://github.com/o/r/issues/2' })])];
    // Each opening rule that picks another tab: an artifact kept for the work item, no status report yet.
    const kept = { groups: rows, status: null, tabs: { tab: 'artifact:chat/p.html', closed: [] } };

    await hello(source, { ...kept, scope: null });
    source.emit('pane', { pane: paired });
    await rendered();
    await click('[data-work-item="1"]');
    await flush();
    await hello(source, kept);
    source.emit('pane', { pane: paired });
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    expect(shown()).toBe('conversation');

    // A tab chosen there stays while the work item is open.
    await openHistory();
    source.emit('pane', { pane: { ...paired, shown: true } });
    await rendered();
    expect(shown()).toBe('history');

    // Back to the list and the same work item again: the conversation, with no new hello.
    await click('.header > button.back-toggle');
    expect(root.classList.contains('listing')).toBe(true);
    await click('[data-work-item="1"]');
    expect(root.classList.contains('listing')).toBe(false);
    expect(shown()).toBe('conversation');

    // Another work item, as from the header's list: the conversation. History, opened, stays open for work item 1.
    await click('#head [data-tab="history"]');
    await click('.header > button.back-toggle');
    await click('[data-work-item="2"]');
    await flush();
    await hello(source, { ...kept, scope: { ...scope, workItemId: 2 }, tabs: { tab: 'console', closed: [] } });
    expect(shown()).toBe('conversation');

    // A refused work item shows why it could not open under its own title.
    await openHistory();
    await click('.header > button.back-toggle');
    refuse = true;
    await click('[data-work-item="1"]');
    await flush();
    await flush();
    refuse = false;
    expect(root.querySelector('.opening-why')?.textContent).toBe('That work item is gone.');

    // A reload: the conversation.
    page.close();
    page = open();
    source = FakeSource.last!;
    await hello(source, { ...kept, scope });
    source.emit('pane', { pane: paired });
    await rendered();
    expect(shown()).toBe('conversation');
    page.close();
  });



  it('creates tabs for every attached web link on selection and opens a pill only after its row is selected', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    const sent: Record<string, unknown>[] = [];
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async (_id, message) => { sent.push(message); return { ok: true }; },
    });
    const source = FakeSource.last!;
    const links = Array.from({ length: 14 }, (_, i) => ({ label: `Site ${i}`, url: `http://site${i}.test:8080/path?q=1#part`, kind: 'url' as const, badge: `Site ${i}`, glyph: '\u{eb15}', color: null, mentioned: false }));
    links[0]!.url = 'https://desk.zoho.com/agent/ticket/1';
    links[1]!.url = 'https://forum.example.com/t/2';
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1', links }), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2', links: [links[1]!] })])];
    await hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(root.querySelectorAll('#detail [data-action="iframe-open"]')).toHaveLength(15);
    expect(root.querySelector('#detail iframe.browser')).toBeNull();
    posts = []; sent.length = 0;
    await click('#list [data-work-item="2"] .row-link.link'); await flush();
    expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2]);
    expect(root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).not.toBe('https://forum.example.com/t/2');
    await hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://forum.example.com/t/2');
    await click('#list [data-work-item="2"] .row-link.link'); await flush();
    expect(root.querySelectorAll('#detail [data-action="iframe-open"]')).toHaveLength(2);
    page.close();
  });

  it('honors the last pill after an acknowledged selection whose hello is late, and drops refused pill requests', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    const sent: Record<string, unknown>[] = [];
    let refuse = false;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); const denied = refuse && url.endsWith('/select'); return { status: denied ? 409 : 200, ok: !denied, json: async () => denied ? { error: 'That work item is gone.' } : serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async (_id, message) => { sent.push(message); return { ok: true }; },
    });
    const source = FakeSource.last!;
    // Each row's pill is its second link, so its tab shows selected only when the pill opened it.
    const pill = (n: number) => ({ label: `Forum ${n}`, url: `https://forum.example.com/t/forum/${n}`, kind: 'url' as const, badge: `Forum ${n}`, glyph: '\u{eb15}', color: null, mentioned: false });
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1', links: [pill(1)] }), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2', links: [pill(2)] })])];
    const selected = () => root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');
    await hello(source, { settings: { iframeBrowser: true }, groups }); await flush(); posts = []; sent.length = 0;
    await click('#list [data-work-item="2"] .row-link.link'); await flush();
    // The server acknowledged 2, but its hello has not arrived. A click on 1 must still ask the server to return to 1.
    await click('#list [data-work-item="1"] .row-link.link'); await flush();
    expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([2, 1]);
    await hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(selected()).not.toBe(pill(2).url);
    await hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(selected()).toBe(pill(1).url);
    refuse = true;
    await click('#list [data-work-item="2"] .row-link.link'); await flush();
    expect(root.textContent).toContain('That work item is gone.');
    await hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(selected()).not.toBe(pill(2).url);
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    page.close();
  });

  it('keeps rapid pill and tab clicks embedded while the new work item waits for site rules', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    onTestFinished(() => { vi.restoreAllMocks(); });
    const sent: Record<string, unknown>[] = [];
    const opened = vi.fn();
    let hold = false;
    let resolve!: (value: unknown) => void;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, openUrl: opened,
      toExtension: async (_id, message) => { sent.push(message); return hold && message['type'] === 'iframe-enable' ? new Promise((done) => { resolve = done; }) : { ok: true }; },
    });
    const source = FakeSource.last!;
    const link = { label: 'Forum', url: 'https://forum.example.com/t/forum/topic', kind: 'url' as const, badge: 'Forum', glyph: '\u{eb15}', color: null, mentioned: false };
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' }), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2', links: [link] })])];
    await hello(source, { settings: { iframeBrowser: true }, groups }); await flush(); sent.length = 0;
    hold = true;
    await click('#list [data-work-item="2"] [data-link="ticket"]'); await flush();
    await hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    await click('#list [data-work-item="2"] .row-link.link'); await flush();
    expect(sent.filter((message) => !String(message['type']).startsWith('iframe-'))).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
    await click('[data-action="iframe-open"][data-url="https://desk.zoho.com/agent/ticket/2"]');
    hold = false; resolve({ ok: true }); await flush();
    expect(root.querySelector('[data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://desk.zoho.com/agent/ticket/2');
    page.close();
  });

  it("opens a web link in a reply's text in a link tab of its own, and leaves it to the browser where the page has none", async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    const sent: Record<string, unknown>[] = [];
    const answer = (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch;
    const items = [reply('r1', 2, { opening: 'See [the log](https://example.com/log).' })];
    const follow = async (): Promise<MouseEvent> => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });

      root.querySelector('li[data-id="r1"] .body a[href="https://example.com/log"]')!.dispatchEvent(event);
      await rendered();
      return event;
    };
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, toExtension: async (_id, message) => { sent.push(message); return { ok: true }; } });

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, items }); await flush();
    expect((await follow()).defaultPrevented).toBe(true);
    await flush();
    expect(root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://example.com/log');
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    page.close();

    // Without the extension the browser follows the link itself.
    const plain = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, items }); await flush();
    expect((await follow()).defaultPrevented).toBe(false);
    plain.close();
  });

  it('uses the local default browser for Ctrl or Meta pill clicks without selecting or calling the extension, and shows refusals', async () => {
    const sent = vi.fn(async () => ({ ok: true }));
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 409, ok: false, json: async () => ({ error: 'The work item no longer links to this.' }) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: true, standalone: () => false, toExtension: sent,
    });
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1), listRow(2, { url: 'https://desk.zoho.com/agent/ticket/2' })])] }); await flush();
    posts = []; sent.mockClear();
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      root.querySelector('#list [data-work-item="2"] [data-link="ticket"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifier }));
      await rendered(); await flush();
    }
    expect(posts.map((post) => post.url)).toEqual(['/v1/conversation/row-open', '/v1/conversation/row-open']);
    expect(posts[0]!.body).toMatchObject({ workItemId: 2, url: 'https://desk.zoho.com/agent/ticket/2' });
    expect(sent).not.toHaveBeenCalled();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    expect(root.querySelector('.toast.toast-danger .toast-text')?.textContent).toBe('The work item no longer links to this.');
    page.close();
  });

  it('opens a Ctrl-clicked pill on the remote device without asking the server or the extension', async () => {
    const opened = vi.fn(), sent = vi.fn(async () => ({ ok: true }));
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, openUrl: opened, toExtension: sent,
    });
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1), listRow(2, { url: 'https://forum.example.com/t/2' })])] }); await flush();
    posts = []; sent.mockClear();
    root.querySelector('#list [data-work-item="2"] [data-link="ticket"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    await rendered(); await flush();
    expect(opened).toHaveBeenCalledExactlyOnceWith('https://forum.example.com/t/2');
    expect(posts).toEqual([]); expect(sent).not.toHaveBeenCalled();
    page.close();
  });

  it('opens links outside without browser tabs or extension prompts when the browser cannot install the extension', async () => {
    window.innerWidth = 1920;
    const opened = vi.fn();
    const sent: Record<string, unknown>[] = [];
    // An iPhone's browser, say: no extension answers, and none can be installed.
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false, openUrl: opened,
      extensionInstallable: () => false, toExtension: async (_id, message) => { sent.push(message); return null; },
    });
    const pr = { label: 'PR #7', url: 'https://github.com/o/r/pull/7', kind: 'pr' as const, badge: '7', glyph: '\u{ea64}', color: null, mentioned: false };

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1', links: [pr] }), listRow(2, { url: 'https://github.com/o/r/issues/2' })])] }); await flush();
    expect(root.querySelector('[data-action="iframe-open"]')).toBeNull();
    expect(root.querySelector('[data-side="browser"], [data-tab="browser"]')).toBeNull();
    expect(root.textContent).not.toContain('extension');
    // The work item's links open as ordinary links, in a new tab, its own row's and another row's alike.
    posts = [];
    await click('#list [data-work-item="1"] [data-link="ticket"]'); await flush();
    await click('#list [data-work-item="2"] [data-link="ticket"]'); await flush();
    expect(opened.mock.calls).toEqual([['https://github.com/o/r/issues/1'], ['https://github.com/o/r/issues/2']]);
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);
    page.close();
  });

  it("selects the link tab and offers a browser tab and the extension in the extension's host while the extension does not answer", async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    const opened = vi.fn();
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => {
        if (url.endsWith('/page-settings-read')) {
          return { status: 200, ok: true, json: async () => ({ settings: { path: 'C:/s.json', version: 'v1', value: { web: { iframeBrowser: true } }, error: null }, harnesses: [], harnessLabels: {}, harnessSettings: {}, templateVariables: [], sourceKinds: [], inUse: {}, enabled: {}, configDir: 'C:/c' }) };
        }
        if (url.endsWith('/page-settings-check')) {
          return { status: 200, ok: true, json: async () => ({ issues: [] }) };
        }
        return { status: 200, ok: true, json: async () => serverAnswer(url, init) };
      }) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false, openUrl: opened,
      extensionInstallable: () => true, toExtension: async () => null,
    });
    const issue = 'https://github.com/o/r/issues/1';
    const pr = { label: 'PR #7', url: 'https://github.com/o/r/pull/7', kind: 'pr' as const, badge: '7', glyph: '\u{ea64}', color: null, mentioned: false };
    const selected = (): string | null | undefined => root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');
    const button = (label: string): HTMLButtonElement | undefined => [...root.querySelectorAll<HTMLButtonElement>('#detail .detail-body button')].find((one) => one.textContent === label);

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: issue, links: [pr] })])] }); await flush();
    // The tab chosen selects, not the first one.
    await click(`#detail [data-action="iframe-open"][data-url="${pr.url}"]`); await flush();
    expect(selected()).toBe(pr.url);
    expect(root.querySelector('#detail')!.textContent).toContain('Install the Volant Code browser extension in this browser, then press "Retry".');
    expect(button('Retry')).not.toBeUndefined();
    button('Open in a browser tab')!.click();
    await rendered();
    expect(opened.mock.calls).toEqual([[pr.url]]);
    button('Get the browser extension')!.click();
    await rendered(); await flush();
    expect(root.querySelector('.settings-page-heading')?.textContent).toBe('Embedded browser');
    expect(root.querySelector('[data-key="settings-extension"]')?.textContent).toContain('Get the browser extension');
    expect(root.querySelector('[data-key="settings-extension"] a[download]')?.getAttribute('href')).toBe('/page/volant-extension.zip');
    await click('[data-action="icon-strip-settings"]'); await flush();
    await click(`#detail [data-action="iframe-open"][data-url="${issue}"]`); await flush();
    expect(selected()).toBe(issue);
    button('Open in a browser tab')!.click();
    await rendered();
    expect(opened.mock.calls.at(-1)).toEqual([issue]);
    // Closing the link tab shown shows the one after it, with none before it; closing the last one, not shown, keeps the tab shown.
    await click(`#detail [data-action="iframe-close"][data-url="${issue}"]`);
    expect(selected()).toBe(pr.url);
    await click('#detail .artifact-tab[data-path="chat/p.html"] .tab-open');
    await click(`#detail [data-action="iframe-close"][data-url="${pr.url}"]`);
    expect(root.querySelector('#detail .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/p.html');
    expect(root.querySelector('#detail .link-tab')).toBeNull();
    page.close();
  });

  it('shows link tabs when the extension answers where its availability could not be determined', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => false, toExtension: async () => ({ ok: true }),
    });

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] }); await flush();
    expect(root.querySelector('#detail [data-action="iframe-open"]')?.getAttribute('data-url')).toBe('https://github.com/o/r/issues/1');
    page.close();
  });

  it('opens a work item without a session on Browser and one with a session on Agent where the column folds', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1000;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
    });
    const source = FakeSource.last!;
    const groups = [listGroup('unstarted', [listRow(1, { url: 'https://github.com/o/r/issues/1' })]), listGroup('progress', [listRow(2, { url: 'https://github.com/o/r/issues/2' }), listRow(3)])];
    const shown = (): string | null | undefined => root.querySelector('.bar-frame + .tabs [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');
    const chat = (): string | null | undefined => root.querySelector('.tabs [data-tab="conversation"]')?.getAttribute('aria-selected');

    // An unstarted work item has no session, so its Agent tab is empty: it opens on its ticket.
    await hello(source, { settings: { iframeBrowser: true }, groups, sessions: [], items: [], state: null, artifacts: [] }); await flush();
    expect(root.classList.contains('wide')).toBe(false);
    expect(shown()).toBe('https://github.com/o/r/issues/1');
    expect(chat()).toBe('false');
    // Its row chosen again shows the ticket again, not the empty Agent tab.
    await click('.tabs [data-tab="conversation"]');
    expect(chat()).toBe('true');
    await click('#list [data-work-item="1"]'); await flush();
    expect(shown()).toBe('https://github.com/o/r/issues/1');
    // A work item with a session opens on Agent, as does one with no session and no link.
    await hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 2 } }); await flush();
    expect(chat()).toBe('true');
    expect(shown()).toBeUndefined();
    await hello(source, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 3 }, sessions: [], items: [], state: null, artifacts: [] }); await flush();
    expect(chat()).toBe('true');
    page.close();
  });

  it('opens on Browser after reloading a work item without a session where the column folds', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1000;
    history.replaceState(null, '', '#w=1');
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
    });

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('unstarted', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])], sessions: [], items: [], state: null, artifacts: [] }); await flush();
    expect(root.querySelector('.bar-frame + .tabs [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url')).toBe('https://github.com/o/r/issues/1');
    expect(root.querySelector('.tabs [data-tab="conversation"]')?.getAttribute('aria-selected')).toBe('false');
    page.close();
  });

  it('opens the column on Browser, else Changes, for a work item opened with History closed, and on History kept open', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' }), listRow(3)])];
    const column = () => {
      const tab = root.querySelector<HTMLElement>('#detail [role="tab"][aria-selected="true"]');

      return tab?.dataset['url'] ?? tab?.querySelector('.tab-label')?.textContent;
    };
    const open = async (workItemId: number, history: boolean) => {
      localStorage.clear();

      if (history) {
        localStorage.setItem('volant.tabs', JSON.stringify({ [`w${workItemId}`]: { side: 'history', tab: 'conversation', parts: { documents: { artifact: null, files: [], file: null }, repository: { changes: false, changesFile: null, filesTab: false, filesFile: null }, history: { history: true } } } }));
      }

      const page = startPage(root, {
        linkKinds: LINK_KINDS,
        fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
        EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
        extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
      });

      await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId }, tabs: null }); await flush();
      const shown = column();

      page.close();
      return shown;
    };

    // History is closed for a work item this device kept no tabs for: its ticket, else Changes, the column's first tab.
    expect(await open(1, false)).toBe('https://github.com/o/r/issues/1');
    expect(await open(3, false)).toBe('Changes');
    // History kept open with the tabs this device left the work item on.
    expect(await open(1, true)).toBe('History');
  });

  it("opens Changes as the column's fallback for a work item with History closed and no link, reading its list and keeping no Changes tab for the work item", async () => {
    window.innerWidth = 1920;
    localStorage.clear();
    history.replaceState(null, '', '#w=3');
    const asked: string[] = [];
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => {
        asked.push(url);
        return { status: 200, ok: true, json: async () => serverAnswer(url, init) };
      }) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
    });

    await hello(FakeSource.last!, { groups: [listGroup('progress', [listRow(3)])], scope: { ...scope, workItemId: 3 }, tabs: null }); await flush();
    expect(root.querySelector('#detail [role="tab"][aria-selected="true"] .tab-label')?.textContent).toBe('Changes');
    expect(root.querySelector('#detail .diff-pane')).not.toBeNull();
    expect(asked.filter((url) => new URL(url, 'http://page').pathname === '/v1/conversation/changes').length).toBeGreaterThan(0);
    // Opened as no choice of the operator's: the work item's kept tabs do not open Changes again.
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(localStorage.getItem('volant.tabs') ?? '{}').w3?.parts?.repository?.changes).toBe(false);
    page.close();
  });

  it("opens the work item's link in the column in place of Changes, opened as its fallback, once the extension answers after the hello", async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    localStorage.clear();
    history.replaceState(null, '', '#');
    let answer = (): void => {};
    const answered = new Promise<void>((done) => (answer = done));
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => true, toExtension: async () => { await answered; return { ok: true }; },
    });
    const column = (): string | null | undefined => root.querySelector('#detail [role="tab"][aria-selected="true"] .tab-label')?.textContent;

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(3, { url: 'https://github.com/o/r/issues/3' })])], scope: { ...scope, workItemId: 3 }, sessions: [], tabs: null, openOn: 'browser' }); await flush();
    expect(column()).toBe('Changes');
    answer();
    await flush();
    await flush();
    expect(column()).toBe('#3');
    page.close();
  });

  describe("restores the kept tabs where the column folds, whichever of the hello and the extension's answer comes first", () => {
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])];
    // `route` is the address reloaded: one naming the work item and no tab, or none, where the hello's scope opens the work item.
    const reload = async (route: string, sessions: unknown[], extensionFirst: boolean) => {
      vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
      window.innerWidth = 1000;
      history.replaceState(null, '', route);
      localStorage.clear();
      localStorage.setItem('volant.tabs', JSON.stringify({ w1: { side: 'history', tab: 'conversation', parts: { documents: { artifact: null, files: [], file: null }, repository: { changes: false, changesFile: null, filesTab: false, filesFile: null }, history: { history: true } } } }));
      let answer = (): void => {};
      const answered = new Promise<void>((done) => (answer = done));
      let asked = 0;
      const page = startPage(root, {
        linkKinds: LINK_KINDS,
        fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
        EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
        extensionInstallable: () => true, toExtension: async () => { asked++; await answered; return { ok: true }; },
      });

      // The page asks the extension once a hello enables the link tabs; the work item's own hello comes after it, as after a select.
      await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, scope: null, sessions: [], items: [], state: null, artifacts: [] }); await flush();

      if (extensionFirst) {
        expect(asked).toBeGreaterThan(0);
        answer();
        await flush();
        await flush();
      }

      await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, sessions, tabs: null }); await flush();
      answer();
      await flush();
      await flush();
      const tab = root.querySelector<HTMLElement>('.bar-frame + .tabs [role="tab"][aria-selected="true"]');
      const folded = tab?.dataset['url'] ?? tab?.dataset['tab'];

      // The column's tab, waiting while it folds, shows once the page is wide.
      window.innerWidth = 1920;
      window.dispatchEvent(new Event('resize'));
      await rendered();
      await flush();
      const column = root.querySelector('#detail [role="tab"][aria-selected="true"] .tab-label')?.textContent;

      page.close();
      return { folded, column };
    };

    for (const route of ['#w=1', '#']) {
      for (const extensionFirst of [true, false]) {
        const order = `${route} ${extensionFirst ? 'extension first' : 'hello first'}`;

        it(`with a session, ${order}`, async () => {
          expect(await reload(route, [session()], extensionFirst)).toEqual({ folded: 'conversation', column: 'History' });
        });

        // One with no session yet opens on its ticket where the column folds; the column keeps the tab this device left it on.
        it(`with no session yet, ${order}`, async () => {
          expect(await reload(route, [], extensionFirst)).toEqual({ folded: 'https://github.com/o/r/issues/1', column: 'History' });
        });
      }
    }
  });

  it("shows a pool ticket clicked in the host beside its start draft until a work item is chosen", async () => {
    const host = extensionHost();
    const { postMessage } = host;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => (url.endsWith('/pool-action') ? { done: true } : serverAnswer(url, init)) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, toExtension: async () => ({ ok: true }),
    });
    const source = FakeSource.last!;
    const actions = [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }];
    const forum = { label: 'Forum', url: 'https://forum.example.com/t/9', kind: 'url' as const, badge: 'Forum', glyph: '\u{eb15}', color: null, mentioned: true };
    const ticket = 'https://desk.zoho.com/agent/ticket/9';
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'zoho 9', sourceKind: 'zoho', url: ticket, links: [forum], actions, main: 'Start' });
    const bare = listRow(0, { workItemId: null, ticketId: 8, title: 'No link', actions, main: 'Start' });
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1' })]), listGroup('unstarted', [pool, bare])];
    const told = (): Record<string, unknown> => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe').at(-1)!;
    const tabs = (): Array<string | null> => [...root.querySelectorAll('#detail [data-action="iframe-open"]')].map((one) => one.getAttribute('data-url'));
    const shown = (): string | null | undefined => root.querySelector('#detail [data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');

    await hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(root.classList.contains('wide')).toBe(true);
    await click('#detail .panel-max'); await flush();
    expect(root.classList.contains('maximized')).toBe(true);
    posts = [];

    // The click shows the pool ticket's start draft with its link tabs in the column, and asks the server for no work item; the maximized
    // column restores.
    await click('#list .row[data-row="ticket:9"]'); await flush(); await flush();
    expect(root.classList.contains('maximized')).toBe(false);
    expect(root.querySelector('#list .row-menu')).toBeNull();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-row')).toBe('ticket:9');
    expect(root.querySelector('#list .row[data-row="ticket:9"]')?.getAttribute('aria-current')).toBe('true');
    expect(['wide', 'launch-open', 'off-conversation'].map((name) => root.classList.contains(name))).toEqual([true, true, false]);
    expect(root.querySelector('.pool-head .title')?.textContent).toBe('Pool ticket');
    expect([root.querySelector('#panel .new-session-pane')?.textContent, root.querySelector<HTMLTextAreaElement>('#composer textarea')?.value]).toEqual(['Not started', 'Fix the ticket.']);
    expect(tabs()).toEqual([ticket, forum.url]);
    expect(shown()).toBe(ticket);
    expect(root.querySelector('#detail .iframe-browser.hosted')).not.toBeNull();
    expect(root.querySelector('#head .tabs')).toBeNull();
    expect(root.querySelector('#panel .timeline')).toBeNull();
    expect(told()).toMatchObject({ item: expect.any(Number), tabs: [ticket, forum.url], url: ticket });
    expect(posts.filter((post) => post.url.endsWith('/select'))).toEqual([]);

    // Its link's pill and tab show that link.
    await click('#list .row[data-row="ticket:9"] .row-link.link'); await flush();
    expect(shown()).toBe(forum.url);
    expect(told()).toMatchObject({ item: expect.any(Number), url: forum.url });
    await click(`#detail [data-action="iframe-open"][data-url="${ticket}"]`); await flush();
    expect(shown()).toBe(ticket);

    // Maximized, the website hides the draft, so Start shows an edited one instead of sending what the operator cannot see.
    const box = () => root.querySelector<HTMLTextAreaElement>('#composer textarea')!;
    const type = async (text: string) => { act(() => { box().value = text; box().dispatchEvent(new Event('input', { bubbles: true })); }); await flush(); };
    await type('Fix the ticket by Friday.');
    await click('#detail .panel-max'); await flush();
    expect([root.classList.contains('maximized'), root.querySelector('.pool-head .row-main')?.textContent]).toEqual([true, 'Start…']);
    await click('.pool-head .row-main'); await flush();
    expect([root.classList.contains('maximized'), posts.some((post) => post.url.endsWith('/pool-action'))]).toEqual([false, false]);
    await type('Fix the ticket.');

    // With its last tab closed the draft has the page alone, and the work item's website under it stays hidden; a pill opens its tab again.
    await click(`#detail [data-action="iframe-close"][data-url="${forum.url}"]`); await flush();
    await click(`#detail [data-action="iframe-close"][data-url="${ticket}"]`); await flush();
    expect([root.classList.contains('wide'), root.querySelector('.pool-head') !== null, root.querySelector<HTMLTextAreaElement>('#composer textarea')?.value]).toEqual([false, true, 'Fix the ticket.']);
    expect(told()).toMatchObject({ tabs: [] });
    expect(told()).not.toHaveProperty('url');
    await click('#list .row[data-row="ticket:9"] .row-link.link'); await flush();
    expect([tabs(), shown()]).toEqual([[forum.url], forum.url]);

    // A pool ticket with no web link shows its draft alone.
    await click('#list .row[data-row="ticket:8"]'); await flush();
    expect([root.querySelector('#list .row-menu'), root.querySelector('.pool-head .title')?.textContent, root.classList.contains('wide'), root.classList.contains('launch-open')]).toEqual([null, 'No link', false, true]);

    // The work item's row shows its conversation and column again, with its own link tab.
    await click('#list [data-work-item="1"]'); await flush();
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-work-item')).toBe('1');
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.querySelector('.pool-head')).toBeNull();
    expect(root.querySelector('#panel .timeline')).not.toBeNull();
    expect([...root.querySelectorAll('#detail [data-action="iframe-open"]')].map((one) => one.getAttribute('data-url'))).toEqual(['https://github.com/o/r/issues/1']);
    expect(told()).toMatchObject({ item: 1, tabs: ['https://github.com/o/r/issues/1'] });

    // Its head's Start picks the ticket, not the work item under it; a ticket that left the pool with no work item gives way to the one before.
    await click('#list .row[data-row="ticket:9"]'); await flush(); await flush();
    await click('.pool-head .row-main'); await flush(); await flush();
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).toMatchObject({ ticketId: 9, id: 'start', prompt: 'Fix the ticket.' });
    expect(posts.find((post) => post.url.endsWith('/pool-action'))?.body).not.toHaveProperty('workItemId');
    expect(root.querySelector('.pool-head')).not.toBeNull();
    await hello(source, { settings: { iframeBrowser: true }, groups: [groups[0]!, listGroup('unstarted', [bare])] }); await flush();
    expect(root.querySelector('.pool-head')).toBeNull();
    expect(root.querySelector('#panel .timeline')).not.toBeNull();
    // The work item shown again keeps its places as the page goes.
    sessionStorage.removeItem('volant.scroll');
    window.dispatchEvent(new Event('pagehide'));
    await rendered();
    expect(sessionStorage.getItem('volant.scroll')).not.toBeNull();
    page.close();
  });

  /** A page in the extension's host with pool ticket 9 shown and started, its work item 42 listed but not yet shown, and what the host was told since Start. */
  const startedInHost = async (width: number) => {
    const host = extensionHost();
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = width;
    const opened: string[] = [];
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => (url.endsWith('/pool-action') ? { done: true } : serverAnswer(url, init)) }; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, toExtension: async () => ({ ok: true }), openUrl: (url) => opened.push(url),
    });
    const source = FakeSource.last!;
    const ticket = 'https://desk.zoho.com/agent/ticket/9';
    const forum = 'https://forum.example.com/t/9';
    const links = [{ label: 'Forum', url: forum, kind: 'url' as const, badge: 'Forum', glyph: '\u{eb15}', color: null, mentioned: true }];
    const START = { id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null };
    const row = { title: 'Pool ticket', ticket: 'zoho 9', sourceKind: 'zoho', url: ticket, links, history: { ticketId: 9, key: 'zoho 9' } };
    const first = listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1' });
    const groups = [listGroup('progress', [first, listRow(42, row)])];
    const told = () => host.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe');
    const selected = () => root.querySelector('[data-action="iframe-open"][aria-selected="true"]')?.getAttribute('data-url');

    await hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [first]), listGroup('unstarted', [listRow(0, { ...row, workItemId: null, ticketId: 9, actions: [START], main: 'start' })])] }); await flush();
    await click('#list .row[data-row="ticket:9"]'); await flush(); await flush();
    if (width < 1200) await click('#head .tabs [role="tab"]');
    const pane = root.querySelector('.iframe-browser.hosted');
    if (pane !== null) await click('.address-bar .address-text, .address-bar button.address');
    host.postMessage.mockClear();
    posts = [];
    await click('.pool-head .row-main'); await flush();
    act(() => source.emit('list', { groups })); await flush(); await flush();
    expect(posts.filter((post) => post.url.endsWith('/select')).map((post) => post.body['workItemId'])).toEqual([42]);
    expect(root.querySelector('.opening-head .title')?.textContent).toBe('Pool ticket');

    /** The server shows a work item: its scope, then its hello. */
    const show = async (workItemId: number, title: string) => {
      const next = { ...scope, title, scopeGen: scope.scopeGen + workItemId, workItemId, workItem: { ...scope.workItem, workItemId, title, sessionId: null }, sessionId: null };

      act(() => source.emit('scope', { scope: next })); await flush();
      await hello(source, { settings: { iframeBrowser: true }, groups, scope: next, sessions: [], items: [], state: null, artifacts: [], more: false }); await flush();
    };

    return { page, host, told, selected, show, ticket, forum, pane, opened };
  };

  it("keeps a pool ticket's link tabs and website in place while its work item opens, and after another work item", async () => {
    const { page, host, told, selected, show, ticket, forum, pane, opened } = await startedInHost(1920);
    const same = () => new Set(told().map((message) => JSON.stringify([message['item'], message['tabs']])));
    const field = root.querySelector<HTMLInputElement>('.address-bar input');

    expect([pane !== null, field !== null]).toEqual([true, true]);
    const { item } = told().at(-1)!;
    expect([same().size, told().every((message) => message['url'] === ticket), root.querySelector('.opening-side'), root.querySelector('#detail .opening-tabs')]).toEqual([1, true, null, null]);
    expect([root.querySelector('.iframe-browser.hosted') === pane, root.querySelector('.address-bar input') === field]).toEqual([true, true]);

    // A link tab pressed meanwhile is the carried one, not the work item's the server still shows.
    await click(`#detail [data-action="iframe-open"][data-url="${forum}"]`); await flush();
    expect([selected(), told().at(-1)!['url'], opened, posts.filter((post) => post.url.endsWith('/page-tabs'))]).toEqual([forum, forum, [], []]);
    await click(`#detail [data-action="iframe-open"][data-url="${ticket}"]`); await flush();
    await show(42, 'Pool ticket');
    expect([root.querySelector('.opening-head'), root.querySelector('.iframe-browser.hosted') === pane, selected()]).toEqual([null, true, ticket]);
    expect([same().size, told().every((message) => message['url'] !== undefined)]).toEqual([1, true]);

    // The host says where the frame is, as one that keeps the frames of a work item left does; then that work item is left and opened again.
    window.dispatchEvent(new MessageEvent('message', { source: host as unknown as Window, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data: { type: 'volant-iframe-location', url: ticket, item, at: `${ticket}#read`, refused: false } })); await flush();
    await click('#list [data-work-item="1"]'); await show(1, 'Fix it');
    expect(told().at(-1)).toMatchObject({ item: 1, keep: [item] });
    await click('#list [data-work-item="42"]'); await show(42, 'Pool ticket');
    expect(told().at(-1)).toMatchObject({ item, tabs: [ticket, forum], url: ticket });
    page.close();
  });

  it("opens a pool ticket's work item on Agent on a narrow page, its website's frame kept", async () => {
    const { page, told, show } = await startedInHost(1024);

    await show(42, 'Pool ticket');
    expect([root.querySelector('#head .tabs [aria-selected="true"]')?.textContent, new Set(told().map((message) => JSON.stringify([message['item'], message['tabs']]))).size, told().some((message) => message['url'] !== undefined)]).toEqual(['Agent', 1, false]);
    page.close();
  });

  it("opens a pool ticket on its website on a narrow page in the host, whose Agent tab shows its start draft, and gives way to the host's handoff", async () => {
    const host = extensionHost();
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1024;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, toExtension: async () => ({ ok: true }),
    });
    const ticket = 'https://desk.zoho.com/agent/ticket/9';
    // The work item under it has no links of its own.
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'zoho 9', sourceKind: 'zoho', url: ticket, actions: [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }], main: 'start' });
    const told = (): Record<string, unknown> => host.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe').at(-1)!;
    const strip = () => [...root.querySelectorAll('#head .tabs [role="tab"]')].map((one) => [one.textContent, one.getAttribute('aria-selected')]);

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: '' })]), listGroup('unstarted', [pool])] }); await flush();
    await click('#list .row[data-row="ticket:9"]'); await flush(); await flush();
    expect(strip()).toEqual([['Agent', 'false'], [expect.any(String), 'true']]);
    expect(['wide', 'launch-open', 'off-conversation'].map((name) => root.classList.contains(name))).toEqual([false, false, true]);
    expect(root.querySelector('#panel .iframe-browser.hosted')).not.toBeNull();
    expect(told()).toMatchObject({ url: ticket });

    act(() => root.querySelector<HTMLElement>('#head .tabs [role="tab"]')!.click()); await flush();
    expect(strip().map(([, selected]) => selected)).toEqual(['true', 'false']);
    expect([root.classList.contains('launch-open'), root.classList.contains('off-conversation'), root.querySelector<HTMLTextAreaElement>('#composer textarea')?.value, root.querySelector('#composer .start-playbook-plain')?.textContent]).toEqual([true, false, 'Fix the ticket.', 'dev:fix']);
    expect(told()).not.toHaveProperty('url');

    // Its website over an edited draft: Start shows the draft instead of sending what the operator cannot see.
    act(() => {
      const box = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;

      box.value = 'Fix it by Friday.';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(`#head [data-action="iframe-open"][data-url="${ticket}"]`); await flush();
    expect([root.classList.contains('off-conversation'), root.querySelector('.pool-head .row-main')?.textContent]).toEqual([true, 'Start…']);
    await click('.pool-head .row-main'); await flush();
    expect([root.querySelector('.pool-head') !== null, root.classList.contains('off-conversation')]).toEqual([true, false]);

    // The extension's host asks for a link of the work item under the draft, which shows again with it.
    const url = 'https://github.com/o/r/pull/99';
    window.dispatchEvent(new MessageEvent('message', { source: host as unknown as Window, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data: { type: 'volant-iframe-select', workItemId: 1, url } }));
    await flush(); await flush();
    expect([root.querySelector('.pool-head'), root.querySelector(`[data-action="iframe-open"][data-url="${url}"]`)?.getAttribute('aria-selected')]).toEqual([null, 'true']);
    page.close();
  });

  it("keeps the work item's tabs as they were chosen when a pool ticket covers it before the page draws the choice", async () => {
    const host = extensionHost();
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, toExtension: async () => ({ ok: true }),
    });
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'zoho 9', sourceKind: 'zoho', url: 'https://desk.zoho.com/agent/ticket/9', actions: [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }], main: 'Start' });
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })]), listGroup('unstarted', [pool, listRow(0, { workItemId: null, ticketId: 8, title: 'No link', actions: [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }], main: 'start' })])];
    const kept = () => JSON.parse(localStorage.getItem('volant.tabs') ?? '{}').w1?.side;

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups, scope: { ...scope, workItemId: 1 } }); await flush();
    expect(kept()).toBe('browser');
    // Files chosen in the column, and the pool ticket clicked, in one task.
    root.querySelector<HTMLElement>('#detail [data-side="files"]')!.click();
    root.querySelector<HTMLElement>('#list .row[data-row="ticket:9"]')!.click();
    await flush();
    expect(root.querySelector('.pool-head')).not.toBeNull();
    expect(kept()).toBe('files');
    // A draft with no links covers it all the same.
    await click('#list .row[data-row="ticket:8"]'); await flush();
    expect([root.querySelector('.pool-head .title')?.textContent, kept()]).toEqual(['No link', 'files']);
    await click('#list [data-work-item="1"]'); await flush();
    expect(root.querySelector('#detail [data-side="files"]')?.getAttribute('aria-selected')).toBe('true');
    page.close();
  });

  it("fits a pool ticket's strip to its room again as the column narrows on a wide page, putting a tab that no longer fits in More", async () => {
    const host = extensionHost();
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    // Size observers that report only when the test says so.
    const reports: Array<(entries: unknown[]) => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(report: (entries: unknown[]) => void) { reports.push(report); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    // The column's head and its strip as wide as `head`, each tab 100 px.
    let head = 1000;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const width = this.matches('.detail-head') || this.matches('#detail .tabs') ? head : this.matches('#detail .tabs > .tab[data-id]') ? 100 : 0;
      return { left: 0, top: 0, right: width, bottom: 30, x: 0, y: 0, width, height: 30, toJSON: () => ({}) } as DOMRect;
    });
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, toExtension: async () => ({ ok: true }),
    });
    const forum = { label: 'Forum', url: 'https://forum.example.com/t/9', kind: 'url' as const, badge: 'Forum', glyph: '\u{eb15}', color: null, mentioned: true };
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', ticket: 'zoho 9', sourceKind: 'zoho', url: 'https://desk.zoho.com/agent/ticket/9', links: [forum], actions: [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }], main: 'Start' });
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })]), listGroup('unstarted', [pool])];
    const tabs = (): number => root.querySelectorAll('#detail .tabs > .tab[data-id]').length;
    const report = async (): Promise<void> => { for (const one of [...reports]) one([]); await flush(); };

    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups }); await flush();
    await click('#list .row[data-row="ticket:9"]'); await flush();
    expect(root.querySelector('.pool-head')).not.toBeNull();
    await report();
    expect(tabs()).toBe(2);
    expect(root.querySelector('#detail .tab-more')).toBeNull();

    // Narrower than both tabs and More: the shown ticket's tab stays and the forum's goes in More, with no draw but the resize's.
    head = 190;
    await report();
    expect(tabs()).toBe(1);
    expect(root.querySelector('#detail .tab-more')).not.toBeNull();
    page.close();
  });

  it("opens a pool ticket's start draft alone when its row is clicked outside the host", async () => {
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false,
      extensionInstallable: () => true, toExtension: async () => ({ ok: true }),
    });
    const pool = listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', url: 'https://desk.zoho.com/agent/ticket/9', actions: [{ id: 'start' as const, label: 'Start', icon: 'play', group: 'main' as const, form: null }], main: 'Start' });

    // The ordinary page shows no website itself, only the extension's host does.
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })]), listGroup('unstarted', [pool])] }); await flush();
    await click('#list .row[data-row="ticket:9"]'); await flush();
    expect([root.querySelector('#list .row-menu'), root.querySelector('.pool-head .title')?.textContent, root.classList.contains('launch-open'), root.classList.contains('wide')]).toEqual([null, 'Pool ticket', true, false]);
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-row')).toBe('ticket:9');
    page.close();
  });

  it("shows the experimental GitHub frame in the extension's host only after extension confirmation and removes it when disabled", async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    window.innerWidth = 1920;
    const sent: unknown[] = [];
    let resolve!: (reply: unknown) => void;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body ? JSON.parse(init.body) : {} }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) } as Response; }) as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, standalone: () => false, extensionInstallable: () => true,
      toExtension: async (_id, message) => { sent.push(message); return message['type'] === 'iframe-enable' ? new Promise((done) => { resolve = done; }) : { ok: true }; },
    });
    const source = FakeSource.last!;
    await hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    expect(root.querySelector('[data-action="iframe-open"]')).not.toBeNull();
    await click('#detail [data-action="iframe-open"]');
    expect(root.querySelector('iframe[data-tip="GitHub browser experiment"]')).toBeNull();
    resolve({ ok: true }); await flush();
    const frame = root.querySelector<HTMLIFrameElement>('iframe[data-tip="GitHub browser experiment"]')!;
    // In the extension's host, the pane offers neither a browser tab, sign-in support nor the extension.
    expect(root.textContent).not.toContain('Open with sign-in support');
    expect(root.querySelector('.iframe-actions')).toBeNull();
    expect(root.textContent).not.toContain('Get the browser extension');
    source.emit('reply', { reply: reply('r9', 9) });
    await rendered(); expect(root.querySelector('iframe[data-tip="GitHub browser experiment"]')).toBe(frame);
    await click('[data-action="artifact"][data-path="chat/p.html"]');
    expect(root.querySelector('#detail .detail-body')!.classList.contains('framed')).toBe(true);
    await click('#detail [data-action="iframe-open"]');
    expect(root.querySelector('#detail .detail-body')!.classList.contains('framed')).toBe(false);
    expect(posts.filter((post) => post.url.endsWith('/pane-pair') || post.url.endsWith('/pane-rect'))).toEqual([]);
    source.emit('settings', { settings: { iframeBrowser: false } });
    await rendered();
    expect(root.querySelector('iframe[data-tip="GitHub browser experiment"]')).toBeNull(); expect(sent.at(-1)).toEqual({ type: 'iframe-disable' });
    page.close();
  });


  it('offers Open in the extension in More actions on an ordinary page while embedded link tabs are on and the extension answers', async () => {
    window.innerWidth = 1920;
    const answer = (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch;
    const sent: Record<string, unknown>[] = [];
    let launched: unknown = { ok: true };
    const extension = async (_id: string, message: Record<string, unknown>): Promise<unknown> => {
      sent.push(message);
      return message['type'] === 'links' ? { links: true, hostLaunch: true } : message['type'] === 'iframe-launch' ? launched : { ok: true };
    };
    const offered = async (): Promise<boolean> => {
      await click('[data-action="list-more"]');
      const shown = root.querySelector('.more-menu [data-action="list-open-in-extension"]') !== null;
      await click('[data-action="list-more"]');
      return shown;
    };
    const groups = [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])];

    // An ordinary page, with the setting on and the extension answering.
    let page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, extensionInstallable: () => true, toExtension: extension });
    let source = FakeSource.last!;
    await hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    await click('[data-action="list-more"]');
    expect(root.querySelector('.more-menu [data-action="list-open-in-extension"]')?.textContent).toBe('Open in the extension');
    await click('.more-menu [data-action="list-open-in-extension"]'); await flush();
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([{ type: 'iframe-launch', workItemId: null, url: null }]);
    expect(root.querySelector('.more-menu')).toBeNull();
    // The extension's refusal shows in the toast.
    launched = { error: 'Turn on Embedded browser tabs, then retry.' };
    await click('[data-action="list-more"]');
    await click('.more-menu [data-action="list-open-in-extension"]'); await flush();
    expect(root.textContent).toContain('Turn on Embedded browser tabs, then retry.');
    // The setting turned off hides it.
    source.emit('settings', { settings: { iframeBrowser: false } }); await flush();
    expect(await offered()).toBe(false);
    page.close();

    // The setting off from the start.
    page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, extensionInstallable: () => true, toExtension: extension });
    await hello(FakeSource.last!, { settings: { iframeBrowser: false }, groups }); await flush();
    expect(await offered()).toBe(false);
    page.close();

    // No extension answers.
    page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, extensionInstallable: () => true, toExtension: async () => null });
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(await offered()).toBe(false);
    page.close();

    // A phone, which cannot install the extension, whatever answers.
    page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, extensionInstallable: () => false, toExtension: extension });
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(await offered()).toBe(false);
    page.close();

    // An older extension, which refuses a launch with no link, is not asked: the toast asks for an update.
    sent.length = 0;
    page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, extensionInstallable: () => true, toExtension: async (_id, message) => { sent.push(message); return message['type'] === 'links' ? { links: true } : { ok: true }; } });
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups }); await flush();
    await click('[data-action="list-more"]');
    await click('.more-menu [data-action="list-open-in-extension"]'); await flush();
    expect(root.textContent).toContain('Update the Volant Code extension. On the browser\'s extensions page, press the extension\'s reload button. Then select "Open in the extension" again.');
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    page.close();

    // Already in the extension's host.
    vi.spyOn(window, 'parent', 'get').mockReturnValue(extensionHost());
    sent.length = 0;
    page = startPage(root, { linkKinds: LINK_KINDS, fetch: answer, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, extensionInstallable: () => true, toExtension: extension });
    source = FakeSource.last!;
    await hello(source, { settings: { iframeBrowser: true }, groups }); await flush();
    expect(await offered()).toBe(false);
    expect(sent.filter((message) => message['type'] === 'iframe-launch')).toEqual([]);
    page.close();
  });

  it('accepts a host link handoff only from its extension parent and opens the requested link tab', async () => {
    const parentWindow = extensionHost();
    const { postMessage } = parentWindow;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parentWindow);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async () => ({ ok: true }),
    });
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    await flush();
    const url = 'https://github.com/o/r/pull/99';
    const data = { type: 'volant-iframe-select', workItemId: 1, url };
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'https://evil.test', data }));
    await rendered();
    expect(root.querySelector(`[data-action="iframe-open"][data-url="${url}"]`)).toBeNull();
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data }));
    await rendered();
    expect(root.querySelector(`[data-action="iframe-open"][data-url="${url}"]`)?.getAttribute('aria-selected')).toBe('true');
    expect(postMessage.mock.calls.some(([message]) => message.url === url)).toBe(true);
    page.close();
  });

  it("keeps the work item's website frame and its selected link through a reconnect's hellos for the same work item", async () => {
    const parentWindow = extensionHost();
    const { postMessage } = parentWindow;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parentWindow);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    vi.useFakeTimers();
    history.replaceState(null, '', '#w=1');
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async () => ({ ok: true }),
    });
    const groups = [listGroup('progress', [listRow(1, { title: 'Fix it', url: 'https://github.com/o/r/issues/1' }), listRow(2, { title: 'Side' })])];
    const source = FakeSource.last!;
    await hello(source, { settings: { iframeBrowser: true }, groups });
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    // The host shows a link the row does not carry, so a follow of the work item afresh would select its first link instead.
    const url = 'https://github.com/o/r/pull/99';
    window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data: { type: 'volant-iframe-select', workItemId: 1, url } }));
    await rendered();
    expect(root.querySelector(`[data-action="iframe-open"][data-url="${url}"]`)?.getAttribute('aria-selected')).toBe('true');
    postMessage.mockClear();
    /** What the page told the host of its frame since the frame was loaded: a discarded frame is told as no work item's. */
    const framesTold = () => postMessage.mock.calls.map(([message]) => message as { type?: string; item?: unknown }).filter((message) => message.type === 'volant-iframe');

    source.emit('error', {});
    await rendered();
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]! * (1 + JITTER));
    await rendered();
    const next = FakeSource.last!;

    expect(next).not.toBe(source);
    // The new stream's first hello, before the page selects its work item on it, then its hello for that work item.
    next.emit('hello', { key: 'pk2', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [], settings: { iframeBrowser: true } });
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    await hello(next, { key: 'pk2', settings: { iframeBrowser: true }, groups });
    // Another new stream whose hello already carries the work item.
    await hello(next, { key: 'pk3', settings: { iframeBrowser: true }, groups });
    await vi.advanceTimersByTimeAsync(0);
    await rendered();

    expect(framesTold().length).toBeGreaterThan(0);
    expect(framesTold().filter((message) => message.item !== 1)).toEqual([]);
    expect(root.querySelector(`[data-action="iframe-open"][data-url="${url}"]`)?.getAttribute('aria-selected')).toBe('true');
    page.close();
  });

  it('has the host keep the website of a work item left, also while the next one opens, until that work item is Done', async () => {
    const postMessage = vi.fn();
    const parentWindow = { postMessage } as unknown as Window;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parentWindow);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async () => ({ ok: true }),
    });
    const source = FakeSource.last!;
    // Both work items have the same link.
    const url = 'https://github.com/o/r/issues/1';
    const rows = [listRow(1, { url }), listRow(2, { url })];
    const reports = () => postMessage.mock.calls.map(([sent]) => sent as { type: string; item: number | null; keep: number[] }).filter((sent) => sent.type === 'volant-iframe');
    const located = async (item: number, at: string) => {
      window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data: { type: 'volant-iframe-location', url, item, at, refused: false, back: false, forward: false, loading: false } }));
      await rendered();
    };

    await hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', rows)] }); await flush();
    await click(`[data-action="iframe-open"][data-url="${url}"]`); await flush();
    await located(1, `${url}#draft`);
    postMessage.mockClear();
    await click('#list .row[data-row="item:2"]'); await flush();
    await hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', rows)], scope: { ...scope, workItemId: 2, scopeGen: scope.scopeGen + 1 } }); await flush();
    // Every report from the click on, those that name no work item too, keeps it.
    expect(reports().length).toBeGreaterThan(0);
    expect(reports().filter((sent) => sent.item !== 1).every((sent) => sent.keep.includes(1))).toBe(true);
    expect(reports().at(-1)).toMatchObject({ item: 2, keep: [1] });
    // A late location of the work item left is not the next one's.
    await located(1, `${url}#late`);
    expect(root.querySelector('.address-bar .address')?.getAttribute('data-tip') ?? '').not.toContain('#late');

    // On the way back every report until the one that shows it keeps it too: the host removes at once what a report leaves out.
    await located(2, url);
    postMessage.mockClear();
    await click('#list .row[data-row="item:1"]'); await flush();
    await hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', rows)], scope: { ...scope, workItemId: 1, scopeGen: scope.scopeGen + 2 } }); await flush();
    const shown = reports().findIndex((sent) => sent.item === 1);
    expect(shown).toBeGreaterThan(0);
    expect(reports().slice(0, shown).filter((sent) => sent.item === null && !sent.keep.includes(1))).toEqual([]);
    expect(reports().at(-1)).toMatchObject({ item: 1, keep: [2] });

    source.emit('list', { groups: [listGroup('progress', [rows[0]!]), listGroup('done', [rows[1]!])] }); await flush();
    expect(reports().at(-1)).toMatchObject({ item: 1, keep: [] });
    page.close();
  });

  it('takes each message the extension host posts', async () => {
    const postMessage = vi.fn();
    const parentWindow = { postMessage } as unknown as Window;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parentWindow);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const sent: Array<Record<string, unknown>> = [];
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => { posts.push({ url, body: init?.body === undefined ? {} : JSON.parse(init.body) }); return { status: 200, ok: true, json: async () => serverAnswer(url, init) }; }) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async (_id, message) => { sent.push(message); return { ok: true }; },
    });
    await hello(FakeSource.last!, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    await flush();
    // Recorded from the host page of build f9a2633c.
    const fromHost = async (data: unknown): Promise<void> => { window.dispatchEvent(new MessageEvent('message', { source: parentWindow, origin: 'chrome-extension://hlbibnhgkgnjkbfledhgjblacloneije', data }));
    await rendered(); };
    const reports = (): Array<Record<string, unknown>> => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe');

    expect(reports().length).toBeGreaterThan(0);
    await fromHost({ type: 'volant-iframe-select', workItemId: 1, url: 'https://github.com/o/r/pull/99' });
    expect(root.querySelector('[data-action="iframe-open"][data-url="https://github.com/o/r/pull/99"]')?.getAttribute('aria-selected')).toBe('true');
    await vi.waitFor(() => expect(reports().at(-1)).toMatchObject({ url: 'https://github.com/o/r/pull/99', holes: [], dim: 0, modal: false }), { timeout: 4_000 });

    // Where the frame is now, as the host's controller posts it (iframeHostController.located), shows in the address bar, which loads the
    // link in its place again.
    await fromHost({ type: 'volant-iframe-location', url: 'https://github.com/o/r/pull/99', at: 'https://github.com/o/r/pull/99/files', refused: false });
    expect(root.querySelector('.address-bar .address')?.getAttribute('data-tip')).toBe('github.com/o/r/pull/99/files');
    // So do its tab's menu's own link actions.
    act(() => void root.querySelector('[data-id="link:https://github.com/o/r/pull/99"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    const windowed = vi.spyOn(window, 'open').mockReturnValue(null);

    act(() => root.querySelector<HTMLElement>('[data-action="tab-window"]')!.click());
    expect(windowed.mock.calls[0]![0]).toBe('https://github.com/o/r/pull/99/files');
    windowed.mockRestore();
    await click('[data-action="address-more"]');
    await click('[data-action="address-home"]');
    expect(postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe-go')).toEqual([{ type: 'volant-iframe-go', url: 'https://github.com/o/r/pull/99', to: 'https://github.com/o/r/pull/99' }]);
    // From extension 0.0.3 on it also says what the frame can do and why a page did not load.
    await fromHost({ type: 'volant-iframe-location', url: 'https://github.com/o/r/pull/99', at: 'https://github.com/login', refused: true, error: 'net::ERR_CONNECTION_REFUSED', back: true, forward: false, loading: false });
    expect(root.querySelector('.address-bar .address-note')?.textContent).toBe('Connection refused');
    await click('.address-bar button[aria-label="Back"]');
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'volant-iframe-step', url: 'https://github.com/o/r/pull/99', step: 'back' }, expect.anything());

    const enables = sent.filter((message) => message['type'] === 'iframe-enable').length;
    await fromHost({ type: 'volant-iframe-resume' });
    await flush();
    expect(sent.filter((message) => message['type'] === 'iframe-enable').length).toBeGreaterThan(enables);
    page.close();
  });

});
