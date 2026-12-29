import { describe, expect, it, vi } from 'vitest';
import { FOLLOW_MAX, IframeBrowser, canInstallExtension, colorAlpha, frameCover } from '../iframeBrowser.js';
import { frameLink, frameUrl, frameLinks, typedAddress } from '../linkTab.js';
import { linksSlice, PAGES_KEPT, PAGES_KEPT_MS } from '../linksSlice.js';
import { Store } from '../../shell/store.js';
import { FRAME_HOLES_MAX, FRAME_URL_MAX } from '@volant/shared/routes/embedding';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { h } from 'preact';
import { BrowserPane } from '../browserPane.js';
import { showPane } from '../../test/pageFixtures.js';

/** Nothing of the page over the frame's slot. */
const NO_COVER = { holes: [], dim: 0, modal: false, hide: false };
const row = (id = 1): PageRow => ({ workItemId: id, ticket: `gh ${id}`, sourceKind: 'github', url: `https://github.com/o/r/issues/${id}`, links: [{ label: 'PR', url: 'https://github.com/o/r/pull/3', kind: 'pr', state: 'merged' }, { label: 'Duplicate', url: `https://github.com/o/r/issues/${id}` }, { label: 'Other', url: 'https://example.com/' }] }) as PageRow;
/** The time and the Done work items the browser reads. */
const clock = { now: 0, done: new Set<number>() };
async function rig(answer: unknown = { ok: true }) {
  const send = vi.fn(async (_message: Record<string, unknown>) => answer);
  const external = vi.fn();
  const extension = vi.fn();
  const tabs = linksSlice(new Store(), LINK_KINDS);
  const browser = new IframeBrowser({ tabs, send, external, now: () => clock.now, done: () => clock.done });
  const host = document.createElement('div');
  const tree = document.createElement('div');
  /** Shows the Browser pane for a row in the host, as the page does. */
  const draw = (shown: PageRow | null, review: boolean): void =>
    showPane(tree, host, h(BrowserPane, { iframe: browser, links: tabs, row: shown, review, external, getExtension: () => extension('extension'), icons: () => ({}) }));
  document.body.append(host);
  browser.configure(true);
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  return { browser, tabs, host, send, external, extension, draw };
}
describe('embedded browser tabs', () => {
  it('rejects unsafe sites and deduplicates row links', () => {
    for (const url of ['https://github.com/o/r', 'https://desk.zoho.com/agent/ticket/1', 'https://forum.example.com/t/2', 'http://localhost:5000/']) expect(frameUrl(url)).toBe(true);
    for (const url of ['bad', 'javascript:alert(1)', 'https://u:p@github.com/', 'file:///secret', 'data:text/html,no', 'http://localhost:47615/', 'http://127.0.0.1:47615/', `${location.origin}/page/`, `https://github.com/${'x'.repeat(FRAME_URL_MAX)}`]) expect(frameUrl(url)).toBe(false);
    expect(frameLinks(LINK_KINDS, null)).toEqual([]);
    expect(frameLinks(LINK_KINDS, row()).map((link) => [link.label, link.name, link.icon])).toEqual([['#1', 'gh 1', { source: 'github' }], ['#3', 'PR', { glyph: '\u{eafe}', color: { dark: '#a371f7', light: '#8250df' } }], ['Other', 'Other', null]]);
  });
  it('names a link tab by its item: #n for GitHub, the ticket number for another source, else its own name or host', () => {
    expect(frameLink(LINK_KINDS, 'https://github.com/o/r/pull/22234/files', 'Fix')).toEqual({ url: 'https://github.com/o/r/pull/22234/files', label: '#22234', name: 'Fix', icon: { glyph: '\u{ea64}', color: null } });
    expect(frameLink(LINK_KINDS, 'https://github.com/o/r/issues/21602#issuecomment-1', 'Bug')).toMatchObject({ label: '#21602', icon: { glyph: '\u{eb0c}', color: null } });
    // A host's case or its default port does not hide the kind.
    for (const url of ['https://GITHUB.COM/o/r/pull/63', 'https://github.com:443/o/r/pull/63']) expect(frameLink(LINK_KINDS, url, 'Fix')).toMatchObject({ url, label: '#63', icon: { glyph: '\u{ea64}', color: null } });
    for (const url of ['https://github.com/o/r', 'https://github.com/o/r/issues', 'https://gitlab.com/o/r/issues/1', 'https://github.com/o/r/issues/1x']) expect(frameLink(LINK_KINDS, url, 'Page')).toMatchObject({ label: 'Page', icon: null });
    // A GitHub link is #n whatever named it, a ticket of its source too.
    expect(frameLink(LINK_KINDS, 'https://github.com/o/r/issues/5', 'gh 5', { kind: 'github', ticket: 'gh 5' })).toEqual({ url: 'https://github.com/o/r/issues/5', label: '#5', name: 'gh 5', icon: { source: 'github' } });
    expect(frameLink(LINK_KINDS, 'https://desk.zoho.com/agent/ticket/4521', 'zoho 4521', { kind: 'zoho', ticket: 'zoho 4521' })).toEqual({ url: 'https://desk.zoho.com/agent/ticket/4521', label: '4521', name: 'zoho 4521', icon: { source: 'zoho' } });
    expect(frameLink(LINK_KINDS, 'https://example.com/a', 'Docs')).toMatchObject({ label: 'Docs', icon: null });
    // A link without a name of its own, or named by its URL, as a bare link in the conversation is, takes its host.
    expect(frameLink(LINK_KINDS, 'https://example.com/a', ' ')).toMatchObject({ label: 'example.com', name: 'example.com' });
    expect(frameLink(LINK_KINDS, 'https://example.com/a', 'https://example.com/a')).toMatchObject({ label: 'example.com' });
  });
  it('opens Volant Code in the extension from an ordinary page, saying why it could not, and launches nothing for a link', async () => {
    const r = await rig();
    r.browser.follow(row(), true); r.draw(row(), true);
    expect(r.browser.open('https://github.com/o/r/pull/3')).toBe(true);
    expect(r.host.querySelector('iframe')).toBeNull();
    expect(r.host.querySelector('.iframe-browser')?.classList.contains('hosted')).toBe(false);
    expect(r.host.querySelectorAll('button')).toHaveLength(0);
    expect(r.send.mock.calls.filter(([message]) => message['type'] === 'iframe-launch')).toEqual([]);
    expect(await r.browser.launch()).toBeNull();
    expect(r.send).toHaveBeenLastCalledWith({ type: 'iframe-launch', workItemId: null, url: null });
    r.send.mockResolvedValueOnce({ error: 'Enable embedded browser tabs first.' });
    expect(await r.browser.launch()).toBe('Enable embedded browser tabs first.');
    r.send.mockResolvedValueOnce(null);
    expect(await r.browser.launch()).toMatch(/^Could not reach the extension/);
    r.send.mockRejectedValueOnce(new Error('gone'));
    expect(await r.browser.launch()).toMatch(/^Could not reach the extension/);
    r.browser.dispose(); r.host.remove();
  });
  it('keeps tab identities through row refreshes, closes and reopens links, and includes every attached link', async () => {
    const r = await rig(); r.browser.follow(row());
    const url = r.browser.tabs[1]!.url;
    expect(r.browser.open(url)).toBe(true); r.browser.follow(row());
    expect(r.browser.selected).toBe(url);
    r.browser.close(url); r.browser.follow(row());
    expect(r.browser.tabs.map((link) => link.url)).not.toContain(url);
    expect(r.browser.open(url)).toBe(true);
    const links = Array.from({ length: 15 }, (_, i) => ({ ...row().links[2]!, label: `Site ${i}`, url: `http://site${i}.test:8080/path?q=1#part` }));
    r.browser.follow({ ...row(), links: [...row().links, ...links] });
    expect(r.browser.tabs).toHaveLength(18);
    for (const link of links) expect(r.browser.open(link.url)).toBe(true);
    expect(r.browser.open('javascript:alert(1)')).toBe(false);
    r.browser.follow(row(2)); expect(r.browser.tabs).toHaveLength(3);
    expect(r.browser.selected).toBe('https://github.com/o/r/issues/2');
    r.browser.dispose(); r.host.remove();
  });
  it('selects the tab after the closed selected one, the one before it at the end, and keeps the selection when another closes', async () => {
    const r = await rig(); r.browser.follow(row());
    const [issue, pr, other] = r.browser.tabs.map((link) => link.url) as [string, string, string];
    r.browser.open('https://docs.example.com/a', 1, 'Docs');
    r.browser.open(pr); r.browser.close(pr);
    expect(r.browser.selected).toBe(other);
    r.browser.close(issue);
    expect(r.browser.selected).toBe(other);
    r.browser.open('https://docs.example.com/a'); r.browser.close('https://docs.example.com/a');
    expect(r.browser.selected).toBe(other);
    r.browser.close(other);
    expect(r.browser.selected).toBe('');
    r.browser.dispose(); r.host.remove();
  });
  it("keeps each work item's link tabs, the added, the closed and the one selected, through another work item, the host's reconnect and a restore", async () => {
    const r = await rig(); r.browser.follow(row());
    const issue = 'https://github.com/o/r/issues/1';
    const pr = 'https://github.com/o/r/pull/3';
    const docs = 'https://docs.example.com/a';
    const urls = () => r.browser.tabs.map((link) => link.url);
    expect(r.browser.open(docs, 1, 'Docs')).toBe(true);
    r.browser.close(issue);
    expect(r.browser.kept(1)).toEqual({ open: [{ url: pr, name: 'PR' }, { url: 'https://example.com/', name: 'Other' }, { url: docs, name: 'Docs' }], closed: [issue], selected: docs });
    expect(r.browser.kept(2)).toBeNull();
    // Another work item and back.
    r.browser.follow(row(2)); expect(urls()).toEqual(['https://github.com/o/r/issues/2', pr, 'https://example.com/']);
    r.browser.follow(row()); expect(urls()).toEqual([pr, 'https://example.com/', docs]);
    expect(r.browser.selected).toBe(docs);
    // The row's links come again: the closed ticket link stays closed.
    r.browser.follow(row()); expect(urls()).not.toContain(issue);
    // The host's reconnect discards the frame; the tabs come back with the work item.
    r.browser.configure(false); r.browser.configure(true); await Promise.resolve(); await Promise.resolve();
    r.browser.follow(row()); expect(urls()).toEqual([pr, 'https://example.com/', docs]);
    expect(r.browser.selected).toBe(docs);
    // A restore for a work item not followed waits for it; a selection no longer among its tabs gives way to its first.
    r.browser.restore(2, { open: [{ url: 'https://docs.example.com/b', name: 'B' }], closed: [], selected: 'https://gone.example.com/' });
    expect(r.browser.kept(1)?.selected).toBe(docs);
    r.browser.follow(row(2)); expect(urls()).toEqual(['https://github.com/o/r/issues/2', pr, 'https://example.com/', 'https://docs.example.com/b']);
    expect(r.browser.tabs.at(-1)?.label).toBe('B');
    expect(r.browser.selected).toBe('https://github.com/o/r/issues/2');
    // A restore of the work item followed applies at once, and an unsafe link stays out.
    r.browser.restore(2, { open: [{ url: 'javascript:alert(1)', name: 'x' }], closed: [pr], selected: 'https://example.com/' });
    expect(urls()).toEqual(['https://github.com/o/r/issues/2', 'https://example.com/', 'https://docs.example.com/b']);
    expect(r.browser.selected).toBe('https://example.com/');
    r.browser.dispose(); r.host.remove();
  });
  it('holds a link focus through a work item change until its site rules are ready', async () => {
    const postMessage = vi.fn();
    const parent = vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    try {
      const r = await rig();
      r.browser.follow(row()); await Promise.resolve(); await Promise.resolve();
      expect(r.browser.ready).toBe(true);
      let resolve!: (value: unknown) => void;
      r.send.mockImplementation(async () => new Promise((done) => { resolve = done; }));
      const next = { ...row(2), url: 'https://desk.zoho.com/agent/ticket/2', links: [{ ...row().links[2]!, url: 'https://forum.example.com/t/forum/topic' }] };
      r.browser.follow(next);
      expect(r.browser.ready).toBe(false);
      expect(r.browser.available).toBe(true);
      expect(r.browser.open(next.links[0]!.url, 2)).toBe(true);
      r.browser.place(NO_COVER);
      expect(postMessage.mock.lastCall?.[0]).not.toHaveProperty('url');
      expect(r.send.mock.lastCall?.[0]).toEqual({ type: 'iframe-enable', urls: [next.url, next.links[0]!.url] });
      resolve({ ok: true }); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      expect(r.browser.ready).toBe(true);
      r.draw(next, false);
      expect(r.browser.selected).toBe('https://forum.example.com/t/forum/topic');
      r.send.mockResolvedValue(null); await r.browser.renew();
      expect(r.browser.open(next.url)).toBe(false);
      r.browser.dispose(); r.host.remove();
    } finally { parent.mockRestore(); }
  });
  it('hides without clearing desired tabs on a failed renewal and clears them on disable', async () => {
    const postMessage = vi.fn();
    const parent = vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    try {
      const r = await rig(); r.browser.follow(row()); await r.browser.renew(); await Promise.resolve(); await Promise.resolve(); r.draw(row(), false);
      expect(r.host.querySelector('.iframe-toolbar')).toBeNull();
      expect(r.host.querySelector('.iframe-warning')).toBeNull();
      // The address bar and the website's slot.
      expect(r.host.querySelector('.iframe-browser.hosted')?.children).toHaveLength(2);
      const slot = r.host.querySelector<HTMLElement>('.iframe-slot')!;
      vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 80, width: 600, height: 400 } as DOMRect);
      r.browser.place(NO_COVER);
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({ item: 1, url: row().url, tabs: [row().url, row().links[0]!.url, row().links[2]!.url], width: 600 });
      r.send.mockResolvedValue(null); await r.browser.renew(); r.browser.place(NO_COVER);
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({ item: 1, tabs: [row().url, row().links[0]!.url, row().links[2]!.url] });
      expect(postMessage.mock.lastCall?.[0]).not.toHaveProperty('url');
      r.browser.configure(false);
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({ item: null, tabs: [] });
      expect(r.send).toHaveBeenLastCalledWith({ type: 'iframe-disable' });
      r.browser.dispose(); r.host.remove();
    } finally { parent.mockRestore(); }
  });
  it('ignores enable answers after disable and offers recovery for missing extensions', async () => {
    let resolve!: (value: unknown) => void;
    const browser = new IframeBrowser({ tabs: linksSlice(new Store(), LINK_KINDS), send: (message) => message['type'] === 'iframe-check' ? new Promise((done) => { resolve = done; }) : Promise.resolve(null), external: vi.fn(), now: () => clock.now, done: () => clock.done });
    browser.configure(true); browser.configure(false); resolve({ ok: true });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); expect(browser.ready).toBe(false);
    const r = await rig(null); r.browser.follow(row());
    // Without the extension a link tab still selects, and its pane offers its link in a browser tab and the extension's download.
    expect(r.browser.select('https://example.com/')).toBe(true);
    expect(r.browser.select('https://not-a-tab.example.com/')).toBe(false);
    expect(r.browser.selected).toBe('https://example.com/');
    r.draw(row(), false);
    expect(r.host.textContent).toContain('Install the Volant Code browser extension');
    const buttons = (): HTMLButtonElement[] => [...r.host.querySelectorAll('button')];
    expect(buttons().map((button) => button.textContent)).toEqual(['Open in a browser tab', 'Get the browser extension', 'Retry']);
    buttons()[0]!.click(); buttons()[1]!.click();
    expect(r.external.mock.calls).toEqual([['https://example.com/']]);
    expect(r.extension.mock.calls).toEqual([['extension']]);
    // A closed tab selected again comes back.
    r.browser.close('https://github.com/o/r/pull/3'); r.browser.select('https://github.com/o/r/pull/3');
    expect(r.browser.tabs.map((link) => link.url)).toContain('https://github.com/o/r/pull/3');
    r.browser.requireReload(); r.draw(row(), false);
    expect(buttons().map((button) => button.textContent)).toEqual(['Reload page']);
    buttons()[0]!.click(); r.draw(row(), false);
    expect(buttons()[0]!.getAttribute('aria-busy')).toBe('true');
    r.browser.dispose(); r.host.remove();
  });
});

describe("the Browser pane's Retry", () => {
  it('is busy while the extension is asked, until it answers, refuses or cannot be reached, or the setting is off', async () => {
    const r = await rig(null);
    const retry = () => [...r.host.querySelectorAll('button')].find((button) => button.textContent === 'Retry')!;
    const busy = (): string | null => (r.draw(row(), false), retry().getAttribute('aria-busy'));

    expect(busy()).toBeNull();

    for (const settle of ['refuses', 'fails', 'is turned off'] as const) {
      let answer = (_: unknown): void => undefined;
      let fail = (): void => undefined;

      r.send.mockImplementationOnce(() => new Promise((done, failed) => { answer = done; fail = () => failed(new Error('gone')); }));
      retry().click();
      expect(busy()).toBe('true');
      // Pressed again, it asks nothing more.
      const asked = r.send.mock.calls.length;
      retry().click();
      expect(r.send.mock.calls).toHaveLength(asked);

      if (settle === 'is turned off') r.browser.configure(false);
      if (settle === 'fails') fail();
      else answer({ ok: false, error: 'No.' });

      await vi.waitFor(() => expect(busy()).toBeNull());
    }

    r.browser.dispose(); r.host.remove();
  });
});

describe('the address bar', () => {
  it('reads a typed address: HTTPS without a scheme, HTTP for this computer, and no search or other scheme', () => {
    expect(typedAddress(' docs.contoso.example/launch#a ')).toBe('https://docs.contoso.example/launch#a');
    expect(typedAddress('http://docs.contoso.example')).toBe('http://docs.contoso.example/');
    expect(typedAddress('localhost:5173/preview')).toBe('http://localhost:5173/preview');
    expect(typedAddress('127.0.0.1')).toBe('http://127.0.0.1/');
    expect(typedAddress('localhost.contoso.example')).toBe('https://localhost.contoso.example/');
    expect(typedAddress('buildbox:8080')).toBe('https://buildbox:8080/');
    for (const text of ['', 'rocket', 'fix the login', 'javascript:alert(1)', 'file:///etc/hosts', 'mailto:kim@acme.example', 'https://']) expect(typedAddress(text)).toBeNull();
  });
  const link = 'https://git.acme.example/acme/rocket/issues/18';
  const acme = (id = 18): PageRow => ({ workItemId: id, ticket: `gh ${id}`, sourceKind: 'github', url: `https://git.acme.example/acme/rocket/issues/${id}`, links: [{ label: 'Docs', url: 'https://docs.contoso.example/launch' }] }) as PageRow;
  const bar = (host: HTMLElement) => {
    const head = host.querySelector<HTMLElement>('.iframe-browser.hosted > .address-bar');
    const button = (label: string) => head?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;
    return {
      head,
      address: head?.querySelector<HTMLElement>('.address') ?? null,
      /** The buttons, those that are disabled in parentheses. */
      tools: [...(head?.querySelectorAll<HTMLButtonElement>('.file-tools > button, .address-more') ?? [])].map((one) => (one.disabled ? `(${one.getAttribute('aria-label')})` : one.getAttribute('aria-label'))),
      button,
      labeled: [...(head?.querySelectorAll<HTMLButtonElement>(':scope > button:not(.address)') ?? [])].map((one) => one.textContent),
    };
  };
  async function hosted() {
    const postMessage = vi.fn();
    const parent = vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    const r = await rig();
    r.browser.follow(acme()); await r.browser.renew(); await Promise.resolve(); await Promise.resolve(); r.draw(acme(), false);
    const sent = () => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe-go' || message['type'] === 'volant-iframe-step');
    const reports = () => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe');
    return { ...r, sent, reports, done: () => { r.browser.dispose(); r.host.remove(); parent.mockRestore(); } };
  }
  /** Opens More actions and gives its rows. */
  const menu = async (host: HTMLElement): Promise<HTMLButtonElement[]> => {
    if (host.querySelector('.address-menu') === null) bar(host).button('More actions')!.click();
    await vi.waitFor(() => expect(host.querySelector('.address-menu')).not.toBeNull());
    return [...host.querySelectorAll<HTMLButtonElement>('.address-menu > button')];
  };
  it('shows the link with Copy and Open in browser until the host says where the frame is, as an older extension never does', async () => {
    const r = await hosted();
    try {
      const shown = bar(r.host);
      expect(shown.address?.textContent).toBe('git.acme.example/acme/rocket/issues/18');
      expect(shown.address?.querySelector('.address-host')?.textContent).toBe('git.acme.example');
      // The tooltip is the address as shown, without the scheme, so it shows only while the address is cut off.
      expect(shown.address?.getAttribute('data-tip')).toBe(shown.address?.textContent);
      expect(shown.tools).toEqual(['Copy link', 'Open in browser']);
      expect(shown.labeled).toEqual([]);
      shown.button('Open in browser')!.click();
      expect(r.external.mock.calls).toEqual([[link]]);
    } finally { r.done(); }
  });
  it('on the link offers Reload, and after the frame left it the page it shows now with Back to the link', async () => {
    const r = await hosted();
    try {
      const tab = r.browser.tabs[0];
      r.tabs.located(link, link, false); r.draw(acme(), false);
      expect(bar(r.host).tools).toEqual(['Reload', 'Copy link', 'Open in browser']);
      bar(r.host).button('Reload')!.click();
      expect(r.sent()).toEqual([{ type: 'volant-iframe-go', url: link, to: link }]);
      // A host's case or a default port is no move off the link.
      r.tabs.located(link, 'https://GIT.acme.example:443/acme/rocket/issues/18', false); r.draw(acme(), false);
      expect(bar(r.host).tools).toEqual(['Reload', 'Copy link', 'Open in browser']);
      const moved = 'https://git.acme.example/acme/rocket/issues/27?notification_referrer_id=NT_1#issuecomment-4';
      r.tabs.located(link, moved, false); r.draw(acme(), false);
      const shown = bar(r.host);
      expect(shown.address?.textContent).toBe('git.acme.example/acme/rocket/issues/27?notification_referrer_id=NT_1#issuecomment-4');
      expect(shown.address?.getAttribute('data-tip')).toBe(shown.address?.textContent);
      expect(shown.tools).toEqual(['Reload', 'Copy link', 'Open in browser', 'More actions']);
      shown.button('Reload')!.click(); shown.button('Open in browser')!.click(); (await menu(r.host)).find((one) => one.textContent === 'Back to the link')!.click();
      // Going to the same address with its fragment would only scroll, so Reload loads it without the fragment.
      expect(r.sent()).toEqual([{ type: 'volant-iframe-go', url: link, to: link }, { type: 'volant-iframe-go', url: link, to: 'https://git.acme.example/acme/rocket/issues/27?notification_referrer_id=NT_1' }, { type: 'volant-iframe-go', url: link, to: link }]);
      expect(r.external.mock.calls).toEqual([[moved]]);
      // The tab keeps the link's name; its tooltip still names the link.
      expect(r.browser.tabs[0]).toEqual(tab);
    } finally { r.done(); }
  });
  it('goes back and forward, reloads, and stops while a page loads, once the extension says what the frame can do', async () => {
    const r = await hosted();
    try {
      const at = (page: string, controls: { back: boolean; forward: boolean; loading: boolean }) => { r.tabs.located(link, page, false, null, controls); r.draw(acme(), false); };
      at(link, { back: false, forward: true, loading: false });
      expect(bar(r.host).tools).toEqual(['(Back)', 'Forward', 'Reload', 'Copy link', 'Open in browser', 'More actions']);
      bar(r.host).button('Forward')!.click();
      at(`${link}/files#c1`, { back: true, forward: false, loading: false });
      expect(bar(r.host).tools).toEqual(['Back', '(Forward)', 'Reload', 'Copy link', 'Open in browser', 'More actions']);
      bar(r.host).button('Back')!.click(); bar(r.host).button('Reload')!.click();
      at(link, { back: false, forward: true, loading: true });
      expect(bar(r.host).head?.querySelector('.codicon-loading')?.getAttribute('aria-label')).toBe('Loading');
      expect(bar(r.host).button('Reload')).toBeNull();
      bar(r.host).button('Stop')!.click();
      expect(r.sent()).toEqual(['forward', 'back', 'reload', 'stop'].map((step) => ({ type: 'volant-iframe-step', url: link, step })));
    } finally { r.done(); }
  });
  it('says why a page did not load, and nothing of it once it loads again', async () => {
    const r = await hosted();
    try {
      const controls = { back: true, forward: false, loading: false };
      for (const [error, reason] of [['BLOCKED_BY_RESPONSE', 'This site does not allow tabs in Volant Code'], ['NAME_NOT_RESOLVED', 'Address not found'], ['CONNECTION_REFUSED', 'Connection refused'], ['INTERNET_DISCONNECTED', 'Offline'], ['CONNECTION_TIMED_OUT', 'Timed out'], ['CERT_DATE_INVALID', 'Certificate not trusted'], ['EMPTY_RESPONSE', 'Did not load (ERR_EMPTY_RESPONSE)']]) {
        r.tabs.located(link, 'http://localhost:5173/', true, `net::ERR_${error}`, controls); r.draw(acme(), false);
        expect(bar(r.host).head?.querySelector('.address-note')?.textContent).toBe(reason);
        expect(bar(r.host).head?.querySelector('.address-warning')?.getAttribute('aria-label')).toBe(reason);
      }
      bar(r.host).button('Reload')!.click();
      expect(r.sent()).toEqual([{ type: 'volant-iframe-step', url: link, step: 'reload' }]);
      r.tabs.located(link, 'http://localhost:5173/', true, 'net::ERR_CONNECTION_REFUSED', { ...controls, loading: true }); r.draw(acme(), false);
      expect(bar(r.host).head?.querySelector('.address-note')).toBeNull();
    } finally { r.done(); }
  });
  it("zooms the page's site in steps, keeps it on this device and tells the host, and leaves the menu open", async () => {
    const r = await hosted();
    const placed = () => { r.browser.place(NO_COVER); return r.reports().at(-1)?.['zoom']; };
    try {
      // An older extension zooms nothing, so on the link it has no menu.
      r.tabs.located(link, link, false); r.draw(acme(), false);
      expect(bar(r.host).button('More actions')).toBeNull();
      r.tabs.located(link, link, false, null, { back: false, forward: false, loading: false }); r.draw(acme(), false);
      const rows = async () => (await menu(r.host)).map((one) => (one.disabled ? `(${one.textContent})` : one.textContent));
      expect(await rows()).toEqual(['Zoom in', 'Zoom out', '(Reset zoom100%)']);
      expect(placed()).toBeUndefined();
      const zoom = async (label: string) => { (await menu(r.host)).find((one) => one.textContent?.startsWith(label))!.click(); r.draw(acme(), false); };
      await zoom('Zoom in'); await zoom('Zoom in');
      expect(await rows()).toContain('Reset zoom125%');
      expect(placed()).toBe(1.25);
      // Another page of the site keeps it, another site has its own, and so has a page opened later.
      expect([r.tabs.zoom(`${link}/files`), r.tabs.zoom('https://docs.contoso.example/launch'), linksSlice(new Store(), LINK_KINDS).zoom(link)]).toEqual([1.25, 1, 1.25]);
      r.tabs.located(link, 'https://docs.contoso.example/launch', false, null, { back: true, forward: false, loading: false }); r.draw(acme(), false);
      expect(placed()).toBeUndefined();
      r.tabs.zoomTo(link, 2); r.tabs.located(link, link, false, null, { back: false, forward: false, loading: false }); r.draw(acme(), false);
      expect(await rows()).toContain('(Zoom in)');
      await zoom('Reset zoom');
      expect(placed()).toBeUndefined();
      expect(localStorage.getItem('volant.linkZooms')).toBe('{}');
    } finally { localStorage.removeItem('volant.linkZooms'); r.done(); }
  });
  it('copies the page the frame shows now', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const r = await hosted();
    try {
      const moved = 'https://git.acme.example/acme/rocket/issues/27';
      r.tabs.located(link, moved, false); r.draw(acme(), false);
      bar(r.host).button('Copy link')!.click();
      await vi.waitFor(() => expect(r.host.querySelector('.address-bar .codicon-check')).not.toBeNull());
      expect(writeText.mock.calls).toEqual([[moved]]);
    } finally { r.done(); }
  });
  it('marks a page that did not load, with a labeled Open in browser for that page, Back to the link and Reload', async () => {
    const r = await hosted();
    try {
      const failed = 'https://login.contoso.example/oauth2/v2.0/authorize?client_id=4f1c2a90';
      r.tabs.located(link, failed, true); r.draw(acme(), false);
      const shown = bar(r.host);
      expect(shown.head?.querySelector('.address-warning')?.getAttribute('aria-label')).toBe('Did not load');
      expect(shown.head?.querySelector('.address-note')?.textContent).toBe('Did not load');
      expect(shown.address?.querySelector('.address-host')?.textContent).toBe('login.contoso.example');
      expect(shown.labeled).toEqual(['Open in browser']);
      expect(shown.tools).toEqual(['Reload', 'Copy link', 'More actions']);
      shown.head!.querySelector<HTMLButtonElement>('.address-open')!.click();
      expect(r.external.mock.calls).toEqual([[failed]]);
      shown.button('Reload')!.click();
      expect(r.sent()).toEqual([{ type: 'volant-iframe-go', url: link, to: failed }]);
      // Once it loads again the mark goes.
      r.tabs.located(link, link, false); r.draw(acme(), false);
      expect(bar(r.host).head?.querySelector('.address-warning')).toBeNull();
      expect(bar(r.host).labeled).toEqual([]);
    } finally { r.done(); }
  });
  /** Presses the address and gives its field. */
  const edit = async (host: HTMLElement): Promise<HTMLInputElement> => {
    bar(host).address!.click();
    await vi.waitFor(() => expect(host.querySelector('input.address')).not.toBeNull());
    return host.querySelector<HTMLInputElement>('input.address')!;
  };
  const type = async (field: HTMLInputElement, text: string): Promise<void> => {
    field.value = text; field.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((done) => setTimeout(done));
  };
  const press = (field: HTMLElement, key: string) => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  const enabled = (r: { send: { mock: { calls: [Record<string, unknown>][] } } }) => r.send.mock.calls.map(([message]) => message).filter((message) => message['type'] === 'iframe-enable');
  it('shows the scheme of an HTTP page, and a press selects the whole address, which Escape or leaving it unchanged restores', async () => {
    const r = await hosted();
    try {
      const local = 'http://localhost:5173/preview?theme=dark#top';
      r.tabs.located(link, local, false); r.draw(acme(), false);
      expect(bar(r.host).address?.textContent).toBe(local);
      let field = await edit(r.host);
      expect([field.value, field.selectionStart, field.selectionEnd]).toEqual([local, 0, local.length]);
      field.dispatchEvent(new FocusEvent('blur'));
      await vi.waitFor(() => expect(r.host.querySelector('input.address')).toBeNull());
      r.tabs.located(link, link, false); r.draw(acme(), false);
      field = await edit(r.host);
      expect(field.value).toBe(link);
      // Changed text stays when the focus leaves for another window.
      await type(field, 'docs.contoso.example/ne'); field.dispatchEvent(new FocusEvent('blur'));
      await new Promise((done) => setTimeout(done));
      expect(r.host.querySelector<HTMLInputElement>('input.address')?.value).toBe('docs.contoso.example/ne');
      press(field, 'Escape');
      await vi.waitFor(() => expect(bar(r.host).address?.textContent).toBe('git.acme.example/acme/rocket/issues/18'));
      expect(r.sent()).toEqual([]);
    } finally { r.done(); }
  });
  it('loads a typed address once the extension embeds its site, which each renewal keeps until another work item shows', async () => {
    const r = await hosted();
    try {
      const field = await edit(r.host);
      await type(field, 'fix the login'); press(field, 'Enter');
      await vi.waitFor(() => expect(r.host.querySelector('.address-error')?.textContent).toBe('Not a web address'));
      expect(field.getAttribute('aria-invalid')).toBe('true');
      await type(field, `${location.origin}/page/`); press(field, 'Enter');
      await vi.waitFor(() => expect(r.host.querySelector('.address-error')?.textContent).toBe('This address cannot open in a tab'));
      expect(r.sent()).toEqual([]);
      await type(field, 'wiki.contoso.example/launch'); press(field, 'Enter');
      const wiki = 'https://wiki.contoso.example/launch';
      // The website stays shown while the extension takes the new site's rule.
      r.draw(acme(), false);
      expect(r.browser.ready).toBe(true);
      await vi.waitFor(() => expect(r.sent()).toEqual([{ type: 'volant-iframe-go', url: link, to: wiki }]));
      expect(enabled(r).at(-1)?.['urls']).toContain(wiki);
      await r.browser.renew();
      expect(enabled(r).at(-1)?.['urls']).toContain(wiki);
      expect(r.sent()).toHaveLength(1);
      r.browser.follow(acme(27)); await r.browser.renew();
      expect(enabled(r).at(-1)?.['urls']).not.toContain(wiki);
    } finally { r.done(); }
  });
  it('ends each typed address: the latest of two for a site loads, one the extension refused never does, nor one whose work item left', async () => {
    const r = await hosted();
    try {
      let answer = (_: unknown): void => undefined;
      const hold = () => r.send.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
      hold();
      r.browser.visit(link, 'https://wiki.contoso.example/a'); r.browser.visit(link, 'https://wiki.contoso.example/b');
      answer({ ok: true });
      await vi.waitFor(() => expect(r.sent().map((message) => message['to'])).toEqual(['https://wiki.contoso.example/b']));
      // Another site typed while the extension is asked is asked for next.
      hold();
      r.browser.visit(link, 'https://wiki.contoso.example/c'); r.browser.visit(link, 'https://blog.contoso.example/');
      answer({ ok: true });
      await vi.waitFor(() => expect(r.sent().at(-1)?.['to']).toBe('https://blog.contoso.example/'));
      expect(r.sent()).toHaveLength(2);
      hold(); r.browser.visit(link, 'https://wiki.contoso.example/d'); answer({ error: 'No.' });
      await vi.waitFor(() => expect(r.browser.ready).toBe(false));
      await r.browser.renew();
      expect(r.browser.ready).toBe(true);
      hold(); r.browser.visit(link, 'https://wiki.contoso.example/e'); r.browser.follow(acme(27)); r.browser.follow(acme()); answer({ ok: true });
      await vi.waitFor(() => expect(r.tabs.asking()).toBe(false));
      expect(r.sent()).toHaveLength(2);
    } finally { r.done(); }
  });
  const moving = { back: true, forward: false, loading: false };
  const refusedAt = (r: Awaited<ReturnType<typeof hosted>>, at: string) => r.browser.located(link, at, true, 'net::ERR_BLOCKED_BY_RESPONSE', moving);
  it('follows a link tab to a site that refused it once the extension embeds that site, which renewals keep', async () => {
    const r = await hosted();
    try {
      const login = 'https://login.contoso.example/authorize?id=4f1c';
      refusedAt(r, login); r.draw(acme(), false);
      // The frame stays while the extension takes the new site.
      expect(r.browser.ready).toBe(true);
      await vi.waitFor(() => expect(r.sent()).toEqual([{ type: 'volant-iframe-go', url: link, to: login }]));
      expect(enabled(r).at(-1)?.['urls']).toContain(login);
      // A site it reached without a refusal is embedded too, once, so its own pages load from then on.
      const before = enabled(r).length;
      r.browser.located(link, 'https://wiki.contoso.example/a', false, null, moving);
      r.browser.located(link, 'https://wiki.contoso.example/b', false, null, moving);
      await vi.waitFor(() => expect(r.tabs.asking()).toBe(false));
      expect(enabled(r)).toHaveLength(before + 1);
      await r.browser.renew();
      expect(enabled(r).at(-1)?.['urls']).toEqual(expect.arrayContaining([login, 'https://wiki.contoso.example/a']));
      expect(r.sent()).toHaveLength(1);
    } finally { r.done(); }
  });
  it('follows no more than FOLLOW_MAX refused addresses in a row, counting again after a page shows, and no other failure or closed tab', async () => {
    const r = await hosted();
    try {
      const chain = async (name: string, count: number) => {
        for (let i = 0; i < count; i++) {
          refusedAt(r, `https://${name}${i}.contoso.example/`);
          await vi.waitFor(() => expect(r.tabs.asking()).toBe(false));
        }
      };
      await chain('a', FOLLOW_MAX + 2);
      expect(r.sent()).toHaveLength(FOLLOW_MAX);
      r.browser.located(link, link, false, null, moving);
      await chain('b', 1);
      expect(r.sent()).toHaveLength(FOLLOW_MAX + 1);
      r.browser.located(link, 'https://down.contoso.example/', true, 'net::ERR_CONNECTION_REFUSED', moving);
      r.browser.located(link, 'https://late.contoso.example/', true, 'net::ERR_BLOCKED_BY_RESPONSE', { ...moving, loading: true });
      r.browser.located('https://other.acme.example/', 'https://login.contoso.example/', true, 'net::ERR_BLOCKED_BY_RESPONSE', moving);
      await vi.waitFor(() => expect(r.tabs.asking()).toBe(false));
      expect(r.sent()).toHaveLength(FOLLOW_MAX + 1);
    } finally { r.done(); }
  });
  it("gives way to the operator's Back, typed address or another page while the extension is asked", async () => {
    const r = await hosted();
    try {
      let answer = (_: unknown): void => undefined;
      const hold = () => r.send.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
      const settled = () => vi.waitFor(() => expect(r.tabs.asking()).toBe(false));
      // Back, whose new location the host has not said yet.
      hold(); refusedAt(r, 'https://a.contoso.example/'); r.browser.step(link, 'back'); answer({ ok: true }); await settled();
      expect(r.sent()).toEqual([{ type: 'volant-iframe-step', url: link, step: 'back' }]);
      hold(); refusedAt(r, 'https://b.contoso.example/'); r.browser.located(link, link, false, null, moving); answer({ ok: true }); await settled();
      expect(r.sent()).toHaveLength(1);
      hold(); refusedAt(r, 'https://c.contoso.example/'); r.browser.visit(link, 'https://wiki.contoso.example/'); answer({ ok: true });
      await vi.waitFor(() => expect(r.sent()).toHaveLength(2));
      await settled();
      expect(r.sent().at(-1)).toEqual({ type: 'volant-iframe-go', url: link, to: 'https://wiki.contoso.example/' });
      // A typed address waiting is not replaced by a refusal.
      hold(); r.browser.visit(link, 'https://blog.contoso.example/'); refusedAt(r, 'https://d.contoso.example/'); answer({ ok: true });
      await vi.waitFor(() => expect(r.sent()).toHaveLength(3));
      await settled();
      expect(r.sent().at(-1)?.['to']).toBe('https://blog.contoso.example/');
    } finally { r.done(); }
  });
  it('follows two link tabs refused while the extension is asked', async () => {
    const r = await hosted();
    try {
      const docs = 'https://docs.contoso.example/launch';
      let answer = (_: unknown): void => undefined;
      r.send.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
      refusedAt(r, 'https://login.contoso.example/a');
      r.browser.located(docs, 'https://login.contoso.example/b', true, 'net::ERR_BLOCKED_BY_RESPONSE', moving);
      answer({ ok: true });
      await vi.waitFor(() => expect(r.sent()).toEqual([
        { type: 'volant-iframe-go', url: link, to: 'https://login.contoso.example/a' },
        { type: 'volant-iframe-go', url: docs, to: 'https://login.contoso.example/b' },
      ]));
    } finally { r.done(); }
  });
  it('forgets where a frame was once its tab closes or another work item shows, and takes no location for a link with no open tab', async () => {
    const r = await hosted();
    try {
      const docs = 'https://docs.contoso.example/launch';
      r.tabs.located(link, `${link}/files`, false); r.tabs.located(docs, `${docs}#stage-2`, false);
      r.tabs.located('https://other.acme.example/', 'https://other.acme.example/b', false);
      expect(r.tabs.location('https://other.acme.example/')).toBeNull();
      r.browser.close(docs);
      expect(r.tabs.location(docs)).toBeNull();
      r.tabs.located(docs, docs, false);
      expect(r.tabs.location(docs)).toBeNull();
      expect(r.tabs.location(link)).toMatchObject({ at: `${link}/files`, refused: false });
      r.browser.follow(acme(27));
      r.browser.follow(acme());
      expect(r.tabs.location(link)).toBeNull();
    } finally { r.done(); }
  });
});
describe('the work items left whose frames stay loaded', () => {
  const at = (id: number) => row(id).url;
  const page = async () => {
    const postMessage = vi.fn();
    const parent = vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    clock.now = 1_000; clock.done = new Set();
    const r = await rig();
    /** Shows a work item whose ticket's frame the host says is loaded, as one from extension 0.0.4 on does. */
    const visit = (id: number, item: number | null | undefined = id) => { r.browser.follow(row(id)); r.browser.located(at(id), `${at(id)}#read`, false, null, null, item); };
    const kept = () => { r.browser.place(null); return postMessage.mock.lastCall?.[0].keep as number[]; };
    return { ...r, postMessage, visit, kept, end: () => { r.browser.dispose(); r.host.remove(); parent.mockRestore(); } };
  };
  it('are kept for 30 minutes, with where their frames were, and only those with a frame', async () => {
    const r = await page();
    try {
      r.visit(1);
      expect(r.kept()).toEqual([]);
      r.browser.follow(row(2));
      expect(r.postMessage.mock.calls.map(([sent]) => sent as { item: number | null }).filter((sent) => sent.item === null).at(-1)).toMatchObject({ tabs: [], keep: [1, 2] });
      r.browser.follow(row(3));
      expect(r.kept()).toEqual([1]);
      r.browser.follow(row(1));
      expect([r.kept(), r.tabs.location(at(1))?.at]).toEqual([[], `${at(1)}#read`]);
      r.browser.follow(row(2)); clock.now += PAGES_KEPT_MS - 1;
      expect(r.kept()).toEqual([1]);
      clock.now += 1;
      expect(r.kept()).toEqual([]);
      r.browser.follow(row(1));
      expect(r.tabs.location(at(1))).toBeNull();
    } finally { r.end(); }
  });
  it('have their link tabs again, however many others were visited since', async () => {
    const r = await page();
    try {
      const added = 'https://docs.contoso.example/launch';
      r.visit(1); r.browser.open(added, 1, 'Launch');
      for (let id = 2; id <= 40; id++) r.browser.follow(row(id));
      expect(r.kept()).toEqual([1]);
      r.browser.follow(row(1));
      expect(r.browser.tabs.map((link) => link.url)).toContain(added);
    } finally { r.end(); }
  });
  it('are the latest 10 left', async () => {
    const r = await page();
    try {
      for (let id = 1; id <= PAGES_KEPT + 2; id++) r.visit(id);
      expect(r.kept()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    } finally { r.end(); }
  });
  it('are not Done, though the one shown keeps its frames until it is left', async () => {
    const r = await page();
    try {
      r.visit(1); r.visit(2);
      clock.done = new Set([1, 2]);
      expect(r.kept()).toEqual([]);
      expect(r.tabs.location(at(2))?.at).toBe(`${at(2)}#read`);
      r.browser.follow(row(3));
      expect(r.kept()).toEqual([]);
    } finally { r.end(); }
  });
  it("end when another environment's work items show, and when embedded tabs turn off", async () => {
    const r = await page();
    try {
      r.visit(1); r.visit(2); r.browser.forgetItems();
      expect(r.postMessage.mock.lastCall?.[0]).toMatchObject({ item: null, tabs: [], keep: [] });
      r.visit(1); r.visit(2); r.browser.configure(false);
      expect(r.postMessage.mock.lastCall?.[0]).toMatchObject({ item: null, tabs: [], keep: [] });
    } finally { r.end(); }
  });
  it('are none for an older extension, which names no work item, and a location of another work item is not taken', async () => {
    const r = await page();
    try {
      r.browser.follow(row(1)); r.browser.located(at(1), `${at(1)}#read`, false);
      r.browser.follow(row(2));
      expect(r.kept()).toEqual([]);
      r.browser.follow(row(1));
      expect(r.tabs.location(at(1))).toBeNull();
      r.browser.located(at(1), 'https://github.com/login', true, 'net::ERR_BLOCKED_BY_RESPONSE', null, 2);
      expect(r.tabs.location(at(1))).toBeNull();
    } finally { r.end(); }
  });
});
describe('frame cover', () => {
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  const layer = (rect: DOMRect, style = '') => {
    const element = document.createElement('div');
    element.setAttribute('style', style);
    document.body.append(element);
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(rect);
    return element;
  };
  const slot = box(1000, 120, 900, 880);
  it('reads backdrop alphas, and an unreadable color as opaque', () => {
    expect(colorAlpha('rgba(0, 0, 0, 0.45)')).toBe(0.45);
    expect(colorAlpha('rgb(0 0 0 / 40%)')).toBe(0.4);
    expect(colorAlpha('rgb(30, 30, 30)')).toBe(1);
    expect(colorAlpha('transparent')).toBe(0);
    expect(colorAlpha('color(srgb 0 0 0)')).toBe(1);
  });
  it('cuts only the layers over the frame, with their corner radius', () => {
    const menu = layer(box(1400, 100, 480, 400), 'border-top-left-radius: 6px');
    const beside = layer(box(300, 60, 400, 540));
    const hidden = layer(box(0, 0, 0, 0));
    expect(frameCover(slot, [menu, beside, hidden, menu], [])).toEqual({ holes: [{ left: 1400, top: 100, width: 480, height: 400, radius: 6 }], dim: 0, modal: false, hide: false });
    document.body.replaceChildren();
  });
  it('darkens a modal frame by its backdrops, hides it under an opaque one, and hides it with more layers than the host takes', () => {
    const dialog = layer(box(0, 0, 1920, 1080), 'background-color: rgba(0, 0, 0, 0.4)');
    const drawer = layer(box(0, 0, 1920, 1080), 'background-color: rgba(0, 0, 0, 0.25)');
    const away = layer(box(0, 0, 500, 500), 'background-color: rgba(0, 0, 0, 0.5)');
    expect(frameCover(slot, [], [dialog, away])).toMatchObject({ dim: 0.4, modal: true, hide: false });
    expect(frameCover(slot, [], [dialog, drawer])).toMatchObject({ dim: 0.55, modal: true, hide: false });
    expect(frameCover(slot, [], [], true)).toMatchObject({ dim: 0, modal: true, hide: false });
    expect(frameCover(slot, [], [layer(box(0, 0, 1920, 1080), 'background-color: rgb(30, 30, 30)')])).toMatchObject({ modal: true, hide: true });
    const many = Array.from({ length: FRAME_HOLES_MAX + 1 }, (_, i) => layer(box(1000 + i * 10, 200, 5, 5)));
    expect(frameCover(slot, many.slice(1), [])).toMatchObject({ hide: false });
    expect(frameCover(slot, many, [])).toMatchObject({ hide: true });
    document.body.replaceChildren();
  });
  it("sends the cover with the frame's place, and no place without a cover or when the cover hides it", async () => {
    const postMessage = vi.fn();
    const parent = vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage } as unknown as Window);
    try {
      const r = await rig(); r.browser.follow(row()); await r.browser.renew(); await Promise.resolve(); await Promise.resolve(); r.draw(row(), false);
      // Once the extension answers, links open in their tabs and the pane holds the website's slot.
      expect(r.browser.available).toBe(true);
      expect(r.browser.open(row().url)).toBe(true);
      r.draw(row(), false);
      expect(r.host.querySelector('.iframe-slot')).not.toBeNull();
      vi.spyOn(r.host.querySelector<HTMLElement>('.iframe-slot')!, 'getBoundingClientRect').mockReturnValue(slot);
      const holes = [{ left: 1400, top: 100, width: 480, height: 400, radius: 6 }];
      r.browser.place({ holes, dim: 0.4, modal: true, hide: false });
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({ url: row().url, left: 1000, holes, dim: 0.4, modal: true });
      r.browser.place({ holes, dim: 1, modal: true, hide: true });
      expect(postMessage.mock.lastCall?.[0]).not.toHaveProperty('url');
      expect(postMessage.mock.lastCall?.[0]).not.toHaveProperty('holes');
      r.browser.place(null);
      expect(postMessage.mock.lastCall?.[0]).not.toHaveProperty('url');
      expect(postMessage.mock.lastCall?.[0]).not.toHaveProperty('holes');
      r.browser.dispose(); r.host.remove();
    } finally { parent.mockRestore(); }
  });
});

describe('canInstallExtension', () => {
  const agents = {
    chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
    chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
    chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1',
    safariIpad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    firefoxWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0',
    chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    chromeAndroidTablet: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  };
  const brands = (...names: string[]) => names.map((brand) => ({ brand }));

  it('allows extension installation for desktop Chrome or Edge user agents', () => {
    expect([agents.chromeWindows, agents.edgeWindows, agents.chromeMac].map((userAgent) => canInstallExtension({ userAgent }))).toEqual([true, true, true]);
  });

  it('disallows extension installation for Safari, Firefox, iOS or Android user agents', () => {
    const cannot = [agents.safariIphone, agents.chromeIphone, agents.safariIpad, agents.safariMac, agents.firefoxWindows, agents.chromeAndroid, agents.chromeAndroidTablet];

    expect(cannot.map((userAgent) => canInstallExtension({ userAgent }))).toEqual(cannot.map(() => false));
  });

  it('uses client hints over the user agent string to decide whether the extension can be installed', () => {
    // Chrome and Edge on a desktop name Chromium among their brands and are not mobile.
    expect(canInstallExtension({ userAgent: '', userAgentData: { brands: brands('Chromium', 'Google Chrome', 'Not_A Brand'), mobile: false, platform: 'Windows' } })).toBe(true);
    expect(canInstallExtension({ userAgent: '', userAgentData: { brands: brands('Chromium', 'Microsoft Edge'), mobile: false, platform: 'macOS' } })).toBe(true);
    // A phone, or an Android tablet, which reports itself as not mobile, cannot, whatever its string says.
    expect(canInstallExtension({ userAgent: agents.chromeWindows, userAgentData: { brands: brands('Chromium', 'Google Chrome'), mobile: true, platform: 'Android' } })).toBe(false);
    expect(canInstallExtension({ userAgent: agents.chromeWindows, userAgentData: { brands: brands('Chromium', 'Google Chrome'), mobile: false, platform: 'Android' } })).toBe(false);
    // Android Chrome in desktop mode names itself desktop Linux; with no fine pointer it counts as the tablet it is.
    const linux = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
    const desktopMode = { brands: brands('Chromium', 'Google Chrome'), mobile: false, platform: 'Linux' };

    expect(canInstallExtension({ userAgent: linux, userAgentData: desktopMode, finePointer: false })).toBe(false);
    expect(canInstallExtension({ userAgent: linux, finePointer: false })).toBe(false);
    expect(canInstallExtension({ userAgent: linux, userAgentData: desktopMode, finePointer: true })).toBe(true);
    expect(canInstallExtension({ userAgent: linux, finePointer: true })).toBe(true);
    // ChromeOS keeps its extensions, mouse or not.
    expect(canInstallExtension({ userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36', finePointer: false })).toBe(true);
    // No brands, as before the hints are read: the string decides.
    expect(canInstallExtension({ userAgent: agents.chromeWindows, userAgentData: { brands: [], mobile: false, platform: '' } })).toBe(true);
  });
});
