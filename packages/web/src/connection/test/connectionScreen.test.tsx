import { t } from '../../language/pageTexts.js';
import { h } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from '../../shell/island.js';
import { toast } from '../../shell/toast.js';
import { connectionScreen } from '../connectionScreen.js';
import { otherEnvironment } from '../environment.js';
import type { ConnectionView } from '../connectionView.js';

/** The connection screen over a view, the shown work item's environment's view and a clock the test sets, its hosts in the document. */
const rig = (view: ConnectionView, local = true, laptop: ConnectionView = { ...view, state: 'live' }) => {
  const root = document.body.appendChild(document.createElement('div'));
  const host = (): HTMLElement => root.appendChild(document.createElement('div'));
  const hosts = { listBanner: host(), banners: [host(), host()], connection: host() };
  const clock = { now: 0, view, laptop, workItem: true };
  const reload = vi.fn();
  const retryLaptop = vi.fn();
  const cards = toast(host());
  const screen = connectionScreen(root, hosts, { view: () => clock.view, local: () => local, reload, retryNow: () => undefined }, { environment: otherEnvironment('https://laptop.example.ts.net'), view: () => clock.laptop, retryNow: retryLaptop }, cards, () => clock.now);
  const tree = document.createElement('div');

  const draw = () => mount(tree, h(screen.Screen, { workItem: clock.workItem }));

  draw();
  return { root, hosts, clock, reload, retryLaptop, cards, redraw: draw, end: () => (unmount(tree), cards.close()) };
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
    const next = () => [was.hosts.listBanner, ...was.hosts.banners].map((one) => one.querySelector('.conn-next')?.textContent);

    expect(next()).toEqual(Array(3).fill('Trying again in 3 s.'));
    // A screen reader hears that the page is offline, not each second.
    expect(was.hosts.banners[0]!.querySelector('[role="status"]')!.textContent).not.toContain('Trying');
    expect(was.root.classList.contains('stale')).toBe(true);
    was.clock.now = 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(next()).toEqual(Array(3).fill('Trying again in 2 s.'));

    // Live again: no banner, no class, and no count goes on.
    was.clock.view = { state: 'live', since: 1_000, lastLiveAt: 1_000, nextAt: null, update: null, outdated: null, local: null };
    was.redraw();
    expect(was.hosts.banners.every((one) => one.childElementCount === 0)).toBe(true);
    expect(was.root.classList.contains('stale')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    was.end();
  });

  it("says over the work item that its environment is offline, counts down and retries that environment, until another view shows, the page's own is offline or it is live", async () => {
    vi.useFakeTimers();
    const own: ConnectionView = { state: 'live', since: 0, lastLiveAt: 0, nextAt: null, update: null, outdated: null, local: null };
    // Never reached by this page, as after a reload.
    const page = rig(own, true, { ...own, state: 'offline', lastLiveAt: null, nextAt: 5_000 });
    const texts = () => [page.hosts.listBanner, ...page.hosts.banners].map((one) => one.querySelector('.conn-banner-text')?.textContent ?? null);
    const dimmed = () => ['stale', 'work-item-stale'].filter((name) => page.root.classList.contains(name));

    expect(texts()).toEqual([null, 'laptop is offline. Trying again in 5 s.', 'laptop is offline. Trying again in 5 s.']);
    expect(dimmed()).toEqual(['work-item-stale']);
    expect(page.hosts.connection.childElementCount).toBe(0);
    page.clock.now = 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(texts()[1]).toBe('laptop is offline. Trying again in 4 s.');
    page.hosts.banners[0]!.querySelector('button')!.click();
    expect(page.retryLaptop).toHaveBeenCalledOnce();

    page.clock.workItem = false;
    page.redraw();
    expect([texts(), dimmed(), vi.getTimerCount()]).toEqual([[null, null, null], [], 0]);

    page.clock.workItem = true;
    page.clock.view = { ...own, state: 'offline', nextAt: 5_000 };
    page.redraw();
    expect(texts().every((text) => text?.startsWith('Offline. Showing the page as it was'))).toBe(true);
    expect(dimmed()).toEqual(['stale']);

    page.clock.view = own;
    page.clock.laptop = own;
    page.redraw();
    expect([texts(), dimmed()]).toEqual([[null, null, null], []]);
    page.end();
  });

  it('keeps Retry and Try now busy while an attempt runs, then shows the countdown again', () => {
    for (const lastLiveAt of [0, null]) {
      const offline = (nextAt: number | null): ConnectionView => ({ state: 'offline', since: 0, lastLiveAt, nextAt, update: null, outdated: null, local: null });
      const page = rig(offline(8_000));
      const shown = () => {
        const button = page.root.querySelector('[data-action="conn-retry"]')!;

        return [page.root.querySelector('.conn-next, .conn-screen-status')!.textContent, button.getAttribute('aria-busy'), button.textContent];
      };
      const label = lastLiveAt === null ? 'Try now' : 'Retry';

      expect(shown()).toEqual(['Trying again in 8 s.', null, label]);
      page.clock.view = offline(null);
      page.redraw();
      expect(shown()).toEqual(['Trying now…', 'true', label]);
      page.clock.view = offline(1_000);
      page.redraw();
      expect(shown()).toEqual(['Trying again in 1 s.', null, label]);
      page.end();
    }
  });

  it("shows Turned off or Signed out in the page's place, whose button reloads the page and stays busy, and no button on this computer signed out", () => {
    for (const [deviceOff, local, title, text, label] of [
      [true, false, 'Turned off', 'This device is turned off. On the computer that runs Volant Code, turn the device on in Settings › Devices, then try again.', 'Try again'],
      [false, false, 'Signed out', 'This device is signed out. Pair the device again to continue.', 'Pair again'],
      [false, true, 'Signed out', 'This browser is signed out. On this computer, run node ~/.volant/server.js web and open the link that the command prints.', undefined],
    ] as const) {
      const page = rig({ state: 'signedOut', since: 0, lastLiveAt: 0, nextAt: null, update: null, outdated: null, local, deviceOff }, local);
      const button = page.hosts.connection.querySelector('button');

      expect([page.hosts.connection.querySelector('h2')?.textContent, page.hosts.connection.querySelector('p')?.textContent, button?.textContent]).toEqual([title, text, label]);

      if (button !== null) {
        expect(button.getAttribute('aria-busy')).toBeNull();
        button.click();
        page.redraw();
        expect(page.reload).toHaveBeenCalledOnce();
        expect(button.isConnected && button.getAttribute('aria-busy')).toBe('true');
      }

      page.end();
    }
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
