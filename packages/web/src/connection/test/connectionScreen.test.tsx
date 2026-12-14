import { h } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from '../../shell/island.js';
import { toast } from '../../shell/toast.js';
import { connectionScreen } from '../connectionScreen.js';
import type { ConnectionView } from '../connectionView.js';
import { DEVICE_OFF } from '@volant/shared/routes/deviceRoutes';

/** The connection screen over a view and a clock the test sets, its hosts in the document. */
const rig = (view: ConnectionView) => {
  const root = document.body.appendChild(document.createElement('div'));
  const host = (): HTMLElement => root.appendChild(document.createElement('div'));
  const hosts = { banners: [host(), host()], connection: host() };
  const clock = { now: 0, view };
  const reload = vi.fn();
  const cards = toast(host());
  const screen = connectionScreen(root, hosts, { view: () => clock.view, local: () => true, reload, retryNow: () => undefined }, cards, () => clock.now);
  const tree = document.createElement('div');

  mount(tree, h(screen.Screen, null));
  return { root, hosts, clock, reload, cards, redraw: () => mount(tree, h(screen.Screen, null)), end: () => (unmount(tree), cards.close()) };
};

describe('the connection screen (connectionScreen.ts)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('counts down to the next attempt each second while offline, in its banners on a page that was live and its screen on one that never was', async () => {
    vi.useFakeTimers();
    const never = rig({ state: 'offline', since: 0, lastLiveAt: null, nextAt: 5_000, update: null, outdated: null, local: null });
    const status = () => never.hosts.connection.querySelector('.conn-screen-status')?.textContent;

    expect(status()).toBe('Trying again in 5 s.');
    expect(never.root.classList.contains('unreachable')).toBe(true);
    never.clock.now = 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(status()).toBe('Trying again in 4 s.');
    never.end();

    const was = rig({ state: 'offline', since: 0, lastLiveAt: 0, nextAt: 3_000, update: null, outdated: null, local: null });
    const retry = () => was.hosts.banners.map((one) => one.querySelector('.conn-retry')?.getAttribute('data-tip'));

    expect(retry()).toEqual(['Trying again in 3 s.', 'Trying again in 3 s.']);
    expect(was.root.classList.contains('stale')).toBe(true);
    was.clock.now = 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(retry()).toEqual(['Trying again in 2 s.', 'Trying again in 2 s.']);

    // Live again: no banner, no class, and no count goes on.
    was.clock.view = { state: 'live', since: 1_000, lastLiveAt: 1_000, nextAt: null, update: null, outdated: null, local: null };
    was.redraw();
    expect(was.hosts.banners.every((one) => one.childElementCount === 0)).toBe(true);
    expect(was.root.classList.contains('stale')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    was.end();
  });

  it('shows Turned off with why in the page\'s place for a device turned off, whose Try again reloads the page', () => {
    const reload = vi.fn();
    const root = document.body.appendChild(document.createElement('div'));
    const host = (): HTMLElement => root.appendChild(document.createElement('div'));
    const hosts = { banners: [host()], connection: host() };
    const screen = connectionScreen(root, hosts, { view: () => ({ state: 'signedOut', since: 0, lastLiveAt: 0, nextAt: null, update: null, outdated: null, local: false, deviceOff: true }), local: () => false, reload, retryNow: () => undefined }, { show: () => undefined, clear: () => undefined }, () => 0);
    const tree = document.createElement('div');

    mount(tree, h(screen.Screen, null));
    expect(hosts.connection.querySelector('h2')?.textContent).toBe('Turned off');
    expect(hosts.connection.querySelector('p')?.textContent).toBe(`${DEVICE_OFF} Turn it on there, then try again.`);
    expect(hosts.connection.querySelector('a')).toBeNull();
    hosts.connection.querySelector<HTMLButtonElement>('button.conn-primary')!.click();
    expect(reload).toHaveBeenCalledOnce();
    unmount(tree);
  });

  it('shows Update ready as a sticky primary card whose Reload reloads the page, once dismissed again only for a newer build, and none once signed out', () => {
    vi.useFakeTimers();
    const page = rig({ state: 'live', since: 0, lastLiveAt: 0, nextAt: null, update: null, outdated: null, local: null });
    const live = (update: string | null): ConnectionView => ({ state: 'live', since: 0, lastLiveAt: 0, nextAt: null, update, outdated: null, local: null });

    expect(page.cards.current()).toBeNull();
    page.clock.view = live('b2');
    page.redraw();
    expect(page.cards.current()).toMatchObject({ text: 'Update ready', tone: 'primary', icon: 'sync', sticky: true, action: { label: 'Reload' } });
    // It has no time.
    vi.advanceTimersByTime(60_000);
    expect(page.cards.current()?.text).toBe('Update ready');

    // Dismissed, it stays away while the server's build is the same, and comes again for a newer one.
    page.cards.clear();
    page.redraw();
    expect(page.cards.current()).toBeNull();
    page.clock.view = live('b3');
    page.redraw();
    expect(page.cards.current()?.text).toBe('Update ready');
    page.cards.current()!.action!.run();
    expect(page.reload).toHaveBeenCalledOnce();

    // Signed out, it goes, since the screen in the page's place takes over.
    page.redraw();
    expect(page.cards.current()?.text).toBe('Update ready');
    page.clock.view = { ...live('b3'), state: 'signedOut', local: false };
    page.redraw();
    expect(page.cards.current()).toBeNull();
    page.end();
  });
});
