import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import type { StateView } from '@volant/shared/routes/conversationRoutes';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { linksFeature } from '../linksFeature.js';
import type { LinksPorts } from '../linksFeature.js';
import type { PageLayers } from '../../shell/layers.js';
import { parseTabSets } from '../tabSets.js';
import { pageMoments } from '../../shell/moments.js';
import { Store } from '../../shell/store.js';
import type { TabKind } from '../tabs.js';
import { listRow, session, showKindPane } from '../../test/pageFixtures.js';
import { mount } from '../../shell/island.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

const scope: ScopeView = { kind: 'page', key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: null, workItemId: 1, cwd: 'D:/w', worktrees: ['D:/w'], sessionFolder: 'D:/w', sessionId: 's' };
const issue = 'https://github.com/o/r/issues/1';
const docs = 'https://example.com/docs';
const state: StateView = { id: 'st-1', sessionId: 's', at: 1_000, headline: 'Fixing tests', stale: null, shortId: 'abc12345', endedAt: null };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Layers with none open, as the page's are while nothing floats over it. */
const noLayers: PageLayers = { sync: () => {}, Sync: () => null, close: () => {}, floating: () => [], backdrops: () => [], modal: () => false, follow: () => {} };

// The link tabs built from their declared inputs alone: the extension, the work item's row and scope, and the page's choices, no page around them.
describe('the link tabs (linksFeature.ts)', () => {
  const pages: AbortController[] = [];

  afterEach(() => {
    for (const page of pages.splice(0)) page.abort();
    vi.restoreAllMocks();
  });

  /** Builds the link tabs on a page the extension's host shows, else, with `hosted` false, on an ordinary page. */
  const build = (extension: (message: Record<string, unknown>) => unknown = () => null, patch: Partial<LinksPorts> = {}, rowByKey: (key: string) => PageRow | null = () => null, hosted = true) => {
    if (hosted) vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage: vi.fn() } as unknown as Window);
    const page = new AbortController();
    const sent: Array<Record<string, unknown>> = [];
    const opened: string[] = [];
    const calls: string[] = [];
    const now = { row: listRow(1, { url: issue }) as PageRow | null, enabled: true };
    const moments = pageMoments();
    // The list's slice, which the link tabs follow, and the other owners' slices they follow, which `changed` says changed.
    const owner = () => {
      const listeners = new Set<(...args: never[]) => void>();

      return {
        subscribe: (listener: (...args: never[]) => void): (() => void) => (listeners.add(listener), () => void listeners.delete(listener)),
        changed: (): void => listeners.forEach((listener) => listener()),
      };
    };
    const listOwner = owner();
    const subscribe = owner().subscribe;
    /** The list changed, as with the work item's row. */
    const changed = listOwner.changed;
    const ports: LinksPorts = {
      store: new Store(),
      linkKinds: LINK_KINDS,
      layers: noLayers,
      signal: page.signal,
      toExtension: async (_id, message) => (sent.push(message), extension(message)),
      installable: () => true,
      openNewTab: (url) => void opened.push(url),
      now: () => 10_000,
      phone: () => false,
      panes: [],
      moments,
      ...patch,
    };
    const feature = linksFeature(ports, {
      settings: { iframeBrowser: () => now.enabled, subscribe },
      connection: { connected: () => true },
      list: { row: () => now.row, itemRow: () => null, icons: () => ({}), iconsOf: () => ({}), review: () => false, done: () => new Set(), rowByKey, subscribe: listOwner.subscribe },
      // A work item with a session and a state, whose History shows: its links do not open on Browser ahead of the conversation.
      session: { scope: () => scope, session: () => session(), state: () => state, subscribe },
      selection: { wanted: () => 1, wantedEnvironment: () => null, placeholder: () => null, subscribe },
      selecting: { select: (id) => void calls.push(`select ${id}`) },
      tabs: {
        shown: () => feature.kind,
        choose: (kind: TabKind) => void calls.push(`choose ${kind.id}`),
        show: (kind: TabKind) => void calls.push(`show ${kind.id}`),
        saveTab: () => void calls.push('save'),
        closeTab: (id) => void calls.push(`close ${id}`),
        ready: () => void calls.push('ready'),
      },
      seen: { hostFocus: () => {} },
      openExtension: () => void calls.push('openExtension'),
      layout: { listing: () => false, wide: () => true, maximized: () => false },
      cover: { shown: () => false, pool: () => null, agent: () => false, showAgent: () => undefined, end: () => undefined, subscribe: () => () => undefined },
      history: { kind: { shows: () => true } },
      rows: () => ({ forRow: (key, run) => (calls.push(`forRow ${key}`), run()), openOutside: (row, url) => void opened.push(`outside ${row.ticketId} ${url}`) }),
    });

    pages.push(page);
    return { feature, moments, page, sent, opened, calls, now, changed };
  };
  const tabUrls = (kind: TabKind): string[] => kind.tabs({ shown: 'browser', layout: 'wide', pick: () => {} }).map((tab) => tab.subject);

  it('asks the extension at the start whether it opens links, and opens a conversation link in its tab group, else in a new tab', async () => {
    const answers = { opened: true };
    const { feature, sent, opened } = build((message) => (message['type'] === 'links' ? { links: true } : { opened: answers.opened }));

    expect(sent).toEqual([{ type: 'links' }]);
    await tick();
    expect(feature.openTextLink(docs, 'Docs')).toBe(true);
    await tick();
    expect(sent.at(-1)).toEqual({ type: 'open', url: docs, until: 10_000 + 2_000 - 500 });
    expect(opened).toEqual([]);

    // The extension did not open it, so the page does.
    answers.opened = false;
    expect(feature.openTextLink(docs, 'Docs')).toBe(true);
    await tick();
    expect(opened).toEqual([docs]);
  });

  it('opens no tab for a link the extension has not answered for once the page has ended', async () => {
    vi.useFakeTimers();

    try {
      const { feature, opened, page } = build((message) => (message['type'] === 'links' ? { links: true } : new Promise(() => {})));

      await vi.advanceTimersByTimeAsync(0);
      expect(feature.openTextLink(docs, 'Docs')).toBe(true);
      page.abort();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(opened).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a conversation link to the browser without the extension or embedded tabs', async () => {
    const { feature, sent, opened } = build();

    await tick();
    expect(feature.openTextLink(docs, 'Docs')).toBe(false);
    expect(sent).toEqual([{ type: 'links' }]);
    expect(opened).toEqual([]);
  });

  it("shows the row's link tabs once the extension answers after the hello, and opens a conversation link in its own tab", async () => {
    const { feature, moments, sent, calls, changed } = build((message) => (message['type'] === 'iframe-enable' ? { ok: true } : null));

    // Before the hello the tabs are not enabled, so the extension is not asked to embed them.
    changed();
    expect(sent).toEqual([{ type: 'links' }]);

    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    expect(sent.at(-1)).toEqual({ type: 'iframe-enable', urls: [issue] });
    await tick();
    expect(calls).toContain('ready');
    expect(tabUrls(feature.kind)).toEqual([issue]);

    calls.length = 0;
    expect(feature.openTextLink(docs, 'Docs')).toBe(true);
    expect(calls).toEqual(['show browser', 'save']);
    expect(tabUrls(feature.kind)).toEqual([issue, docs]);
    expect(feature.kind.route()).toEqual({ t: 'link', with: { u: docs } });
  });

  it('asks for a reload when the setting changes after the hello, and tells the extension the tabs are off when the page ends', async () => {
    const { feature, moments, sent, now, page } = build((message) => (message['type'] === 'iframe-enable' ? { ok: true } : null));

    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    await tick();
    now.enabled = false;
    moments.event.announce({ type: 'settings', before: null, data: { type: 'settings' } as PageEvent, reconnected: false });
    expect(sent.at(-1)).toEqual({ type: 'iframe-disable' });

    const pane = document.createElement('div');
    const tree = document.createElement('div');

    showKindPane(tree, pane, feature.kind.pane);
    expect(pane.textContent).toContain('Reload the page to apply the change to "Embedded browser tabs".');

    sent.length = 0;
    page.abort();
    // Already off: nothing more to tell.
    expect(sent).toEqual([]);
  });

  it("keeps a work item's link tabs as left, gives them back, and refuses a kept set in another form", async () => {
    const first = build((message) => (message['type'] === 'iframe-enable' ? { ok: true } : null));

    first.moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    await tick();
    first.changed();
    first.feature.openLink(docs, 'Docs', false);
    first.feature.kind.close!({ id: `link:${issue}`, fit: 0, selected: false, unread: false, closable: true, subject: issue, label: '', choose: () => undefined, tab: () => null as never, row: () => null as never });

    const kept = first.feature.tabs.keep()['links'];

    // A link a route opened has no name of its own, so it is named by its host.
    expect(kept).toEqual({ open: [{ url: docs, name: 'example.com' }], closed: [issue], selected: docs });
    expect(parseTabSets(JSON.stringify({ w1: { side: 'browser', tab: 'conversation', parts: { links: { links: kept } } }, w2: { side: 'browser', tab: 'conversation', parts: { links: { links: { ...kept as object, closed: 'x' } } } } }), { links: first.feature.tabs })).toEqual({
      w1: { side: 'browser', tab: 'conversation', parts: { links: { links: kept } } },
    });

    // Another page gets them back: the ticket's link stays closed, and the link opened from the conversation is a tab of the work item's.
    const second = build((message) => (message['type'] === 'iframe-enable' ? { ok: true } : null));

    second.now.row = listRow(1, { url: issue });
    second.moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    await tick();
    second.feature.tabs.restore({ links: kept }, 1);
    second.changed();
    expect(tabUrls(second.feature.kind)).toEqual([docs]);
    expect(second.feature.kind.shows()).toBe(true);
  });

  it("hides the link tabs while the extension's host takes the site rules again after a close, where this browser cannot install the extension", async () => {
    {
      let hold: ((answer: unknown) => void) | null = null;
      const { feature, moments, now, changed } = build((message) => (message['type'] !== 'iframe-enable' ? null : hold === null ? { ok: true } : new Promise((done) => (hold = done))), { installable: () => false });

      now.row = listRow(1, { url: issue, links: [{ label: 'Docs', url: docs, kind: 'url' } as PageRow['links'][number]] });
      moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
      changed();
      await tick();
      await tick();
      expect(tabUrls(feature.kind)).toEqual([issue, docs]);

      // The close changes the tabs' sites, so the host is asked for their rules again; until it answers, no tab shows.
      hold = () => {};
      feature.kind.close!({ id: `link:${docs}`, fit: 0, selected: false, unread: false, closable: true, subject: docs, label: '', choose: () => undefined, tab: () => null as never, row: () => null as never });
      expect(tabUrls(feature.kind)).toEqual([]);
    }
  });

  it("follows the work item's row as the list changes it", async () => {
    const { feature, moments, now, changed } = build((message) => (message['type'] === 'iframe-enable' ? { ok: true } : null));

    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    await tick();
    changed();
    expect(tabUrls(feature.kind)).toEqual([issue]);

    now.row = listRow(1, { url: issue, links: [{ label: 'Docs', url: docs, kind: 'url' } as PageRow['links'][number]] });
    changed();
    // The host takes the new site's rules first.
    await tick();
    expect(tabUrls(feature.kind)).toEqual([issue, docs]);
  });

  it("closes a work item's link tab by its close mark through the page's close", async () => {
    const { feature, moments, calls, changed } = build();
    const host = document.createElement('div');

    changed();
    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    await tick();
    mount(host, feature.kind.tabs({ shown: 'browser', layout: 'wide', pick: () => {} }).map((tab) => tab.tab()));
    calls.length = 0;
    host.querySelector<HTMLElement>(`.link-tab .tab-close[data-url="${issue}"]`)!.click();
    expect(calls).toEqual([`close link:${issue}`]);
  });

  it("opens no link in the extension's tab group while embedded tabs are off: a clicked link opens in a browser tab, a route's in none", async () => {
    const { feature, moments, sent, opened, calls, now } = build((message) => (message['type'] === 'links' ? { links: true } : message['type'] === 'open' ? { opened: true } : { ok: true }));

    now.enabled = false;
    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    await tick();
    // A reply's link is left to the browser.
    expect(feature.openTextLink(docs, 'Docs')).toBe(false);
    // A row's link opens outside the page, a History link in a new tab, and a route's link nowhere.
    feature.openRowLink('w:1', listRow(1, { url: issue }), issue);
    feature.openLink(docs, 'Docs');
    feature.openLink(issue, '', false);
    await tick();
    expect(opened).toEqual([`outside null ${issue}`, docs]);
    expect(sent).toEqual([{ type: 'links' }]);
    expect(calls).toEqual([]);
    expect(feature.kind.shows()).toBe(false);

    // Turned on, and the page reloaded: the tab group takes them again.
    const on = build((message) => (message['type'] === 'links' ? { links: true } : message['type'] === 'open' ? { opened: true } : null));

    on.moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    await tick();
    on.feature.openRowLink('w:1', listRow(1, { url: issue }), issue);
    expect(on.feature.openTextLink(docs, 'Docs')).toBe(true);
    await tick();
    expect(on.sent.filter((one) => one['type'] === 'open').map((one) => one['url'])).toEqual([issue, docs]);
    expect(on.opened).toEqual([]);

    // Turned off again without a reload: links open outside the page at once.
    on.now.enabled = false;
    on.moments.event.announce({ type: 'settings', before: null, data: { type: 'settings' } as PageEvent, reconnected: false });
    on.sent.length = 0;
    on.feature.openRowLink('w:1', listRow(1, { url: issue }), issue);
    expect(on.feature.openTextLink(docs, 'Docs')).toBe(false);
    await tick();
    expect(on.opened).toEqual([`outside null ${issue}`]);
    expect(on.sent.filter((one) => one['type'] === 'open')).toEqual([]);
  });

  it.each([true, false])('opens links as with embedded tabs off on a page outside the extension\'s host, whatever the setting (on: %s)', async (enabled) => {
    // An extension that would group and embed every link it is asked to.
    const { feature, moments, sent, opened, calls, now, changed } = build((message) => (message['type'] === 'links' ? { links: true } : message['type'] === 'open' ? { opened: true } : { ok: true }), {}, () => null, false);

    now.enabled = enabled;
    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    changed();
    await tick();
    expect(feature.kind.shows()).toBe(false);
    expect(feature.kind.opens!()).toBe(false);
    expect(feature.openTextLink(docs, 'Docs')).toBe(false);
    feature.openRowLink('w:1', listRow(1, { url: issue }), issue);
    feature.openLink(docs, 'Docs');
    feature.openLink(issue, '', false);
    await tick();
    expect(opened).toEqual([`outside null ${issue}`, docs]);
    // The extension is asked only whether it opens links, never to embed, launch its host or open one.
    expect(sent).toEqual([{ type: 'links' }]);
    expect(calls).toEqual([]);
  });

  it("opens a row's link in the extension's tab group, else as the page says, and embeds no pool ticket's links outside the extension's host", async () => {
    const pool = listRow(0, { workItemId: null, ticketId: 9, url: issue });
    const { feature, sent, opened } = build((message) => (message['type'] === 'links' ? { links: false } : null), {}, () => pool, false);

    await tick();
    expect(feature.pool.embeds(pool)).toBe(false);

    feature.openRowLink('pool:9', pool, issue);
    expect(opened).toEqual([`outside 9 ${issue}`]);
    expect(sent).toEqual([{ type: 'links' }]);
  });
});
