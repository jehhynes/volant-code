import { describe, expect, it, vi } from 'vitest';
import { framePlacement } from '@volant/shared/routes/embedding';
const placement = { type: 'volant-iframe', url: 'https://github.com/o/r', left: 100, top: 50, width: 600, height: 400, holes: [], dim: 0, modal: false };
import { FrameHistory } from '../frameHistory.js';
import { IframeHostController } from '../iframeHostController.js';

describe('extension host messages', () => {
  it("passes on the color scheme the page reports, and none for a page that reports none or another value", () => {
    const app = {};
    const scheme = vi.fn();
    const controller = new IframeHostController({ origin: 'http://localhost:4000', appWindow: () => app, now: () => 0, show: vi.fn(), reconcile: vi.fn(), title: vi.fn(), leave: vi.fn(), scheme, viewport: () => ({ width: 900, height: 700 }), tell: vi.fn(), moved: () => null, history: () => null, step: vi.fn(), go: () => false });
    controller.allow();
    const data = { type: 'volant-iframe', epoch: 'first', item: 1, tabs: [], title: 'Volant Code' };
    [{ scheme: 'dark' }, { scheme: 'light' }, {}, { scheme: 'sepia' }].forEach((extra, at) => controller.message({ source: app, origin: 'http://localhost:4000', data: { ...data, seq: at + 1, ...extra } }));
    expect(scheme.mock.calls).toEqual([['dark'], ['light'], [null], [null]]);
  });
  it('does not renew the page heartbeat when live authority is checked again', () => {
    let now = 0;
    const show = vi.fn();
    const controller = new IframeHostController({ origin: 'https://pc.tail.ts.net', appWindow: () => ({}),
      now: () => now, show, reconcile: vi.fn(), title: vi.fn(), leave: vi.fn(), viewport: () => ({ width: 900, height: 700 }), tell: vi.fn(), moved: () => null, history: () => null, step: vi.fn(), go: () => false });
    controller.allow(); now = 10_000; controller.allow(); now = 15_001; controller.tick();
    expect(show).toHaveBeenLastCalledWith(null);
  });
  it('rejects stale or malformed desired state without reconciling it', () => {
    const app = {};
    const show = vi.fn(), reconcile = vi.fn();
    const controller = new IframeHostController({ origin: 'http://localhost:4000', appWindow: () => app, now: () => 0, show, reconcile, title: vi.fn(), leave: vi.fn(), viewport: () => ({ width: 900, height: 700 }), tell: vi.fn(), moved: () => null, history: () => null, step: vi.fn(), go: () => false });
    controller.allow();
    const data = { ...placement, epoch: 'first', seq: 1, item: 1, tabs: [placement.url] };
    const send = (value: unknown) => controller.message({ source: app, origin: 'http://localhost:4000', data: value });
    expect(send(data)).toBe(true);
    expect(send(data)).toBe(false);
    for (const invalid of [{ ...data, seq: 0 }, { ...data, seq: NaN }, { ...data, seq: 2, item: 1.5 }, { ...data, seq: 2, tabs: ['javascript:alert(1)'] }, { ...data, seq: 2, tabs: [placement.url, placement.url] }, { ...data, seq: 2, url: 'https://github.com/other' }, { ...data, seq: 2, tabs: [12] }, { ...data, seq: 2, url: undefined, tabs: ['http://localhost:4000/page/'] }, { ...data, seq: 2, url: undefined, tabs: ['http://127.0.0.1:4000/page/'] }, { ...data, seq: 2, url: undefined, tabs: ['http://localhost:47615/'] }]) expect(send(invalid)).toBe(false);
    // A new page instance first ends every frame of the one before.
    expect(reconcile.mock.calls).toEqual([[null, [], []], [1, [placement.url], []]]);
    expect(send({ ...data, epoch: 'second', seq: 0 })).toBe(true);
    expect(reconcile.mock.calls.slice(2)).toEqual([[null, [], []], [1, [placement.url], []]]);
    expect(send({ ...data, seq: 99 })).toBe(false);
    const tabs = Array.from({ length: 15 }, (_, i) => `http://site${i}.test:8080/path?q=1#part`);
    expect(send({ ...data, epoch: 'second', seq: 1, url: undefined, tabs })).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(1, tabs, []);
    for (const url of ['https://desk.zoho.com/agent/ticket/1', 'https://forum.example.com/t/1', 'http://localhost:5000/']) expect(framePlacement({ ...placement, url }, 900, 700)?.url).toBe(url);
  });
  it('refuses messages before authentication, from GitHub or another origin, and hides on missed heartbeats', () => {
    const app = {};
    let now = 0;
    const show = vi.fn();
    const title = vi.fn();
    const leave = vi.fn();
    const controller = new IframeHostController({
      origin: 'https://pc.tail.ts.net',
      appWindow: () => app,
      now: () => now,
      show,
      title,
      leave,
      reconcile: vi.fn(),
      viewport: () => ({ width: 900, height: 700 }), tell: vi.fn(), moved: () => null, history: () => null, step: vi.fn(), go: () => false,
    });
    const event = { source: app, origin: 'https://pc.tail.ts.net', data: { ...placement, epoch: 'first', seq: 1, item: 1, tabs: [placement.url], title: '(2) Volant Code' } };
    expect(controller.message(event)).toBe(false);
    expect(show).not.toHaveBeenCalled();
    controller.allow();
    for (const other of [
      { ...event, source: {} },
      { ...event, source: null },
      { ...event, origin: 'https://github.com' },
      { ...event, data: null },
      { ...event, data: { type: 'other' } },
    ])
      expect(controller.message(other)).toBe(false);
    expect(show).not.toHaveBeenCalled();
    expect(title).not.toHaveBeenCalled();
    expect(controller.message(event)).toBe(true);
    expect(show).toHaveBeenLastCalledWith({ url: 'https://github.com/o/r', left: 100, top: 50, width: 600, height: 400, holes: [], dim: 0, modal: false });
    expect(title).toHaveBeenLastCalledWith('(2) Volant Code');
    controller.block();
    expect(show).toHaveBeenLastCalledWith(null);
    expect(controller.message({ ...event, data: { ...event.data, seq: 2 } })).toBe(false);
    controller.allow();
    show.mockClear();
    expect(controller.message({ ...event, data: { ...event.data, seq: 2 } })).toBe(true);
    now = 15_000;
    controller.tick();
    expect(show).toHaveBeenCalledTimes(1);
    now = 15_001;
    controller.tick();
    expect(show).toHaveBeenLastCalledWith(null);
    expect(controller.message({ ...event, data: { type: 'volant-iframe', epoch: 'first', seq: 3, item: 1, tabs: [] } })).toBe(true);
    expect(show).toHaveBeenLastCalledWith(null);
    expect(controller.message({ ...event, data: { type: 'volant-iframe-disabled' } })).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(controller.message({ ...event, origin: 'https://evil.test', data: { type: 'volant-iframe-disabled' } })).toBe(false);
    expect(leave).toHaveBeenCalledTimes(1);
  });
  it("tells the page where a link tab's frame is now, and why a page did not load, and loads a page in it or takes a step for the page", () => {
    const app = {};
    const link = 'https://git.acme.example/acme/rocket/issues/18';
    const go = vi.fn(() => true), step = vi.fn();
    const history = new FrameHistory();
    const controller = new IframeHostController({ origin: 'http://localhost:4000', appWindow: () => app, now: () => 0, show: vi.fn(), reconcile: vi.fn(), title: vi.fn(), leave: vi.fn(), viewport: () => ({ width: 900, height: 700 }), tell: vi.fn(), moved: (frameId, url, event) => (frameId === 7 ? (history.event(url, event), link) : null), history: (url) => (url === link ? history : null), step, go });
    const moved = 'https://git.acme.example/acme/rocket/issues/27?tab=files#c1';
    // Before authentication nothing is loaded, but where a frame is still is told: a frame hidden by a block may move meanwhile.
    expect(controller.message({ source: app, origin: 'http://localhost:4000', data: { type: 'volant-iframe-go', url: link, to: moved } })).toBe(false);
    expect(controller.place(link)).toBeNull();
    expect(controller.located(7, moved, { type: 'shows', adds: false })).toEqual({ type: 'volant-iframe-location', url: link, item: null, at: moved, refused: false, back: false, forward: false, loading: false });
    controller.allow();
    // A sign-in redirect's long address is told whole.
    const refused = `https://login.contoso.example/oauth2/authorize?client_id=4f1c&state=${'s'.repeat(2100)}`;
    // `refused` is true for every failure, the only mark an older page reads.
    expect(controller.located(7, refused, { type: 'fails', error: 'net::ERR_CONNECTION_REFUSED' })).toEqual({ type: 'volant-iframe-location', url: link, item: null, at: refused, refused: true, error: 'net::ERR_CONNECTION_REFUSED', back: true, forward: false, loading: false });
    // Another frame (the page's, or one nested in the website) and an address no frame may load tell nothing.
    expect(controller.located(3, moved, { type: 'begins' })).toBeNull();
    for (const url of ['about:blank', 'http://localhost:4000/page/', 'http://127.0.0.1:47615/']) expect(controller.located(7, url, { type: 'begins' })).toBeNull();
    const send = (data: unknown, source: unknown = app) => controller.message({ source, origin: 'http://localhost:4000', data });
    expect(send({ type: 'volant-iframe-go', url: link, to: moved })).toBe(true);
    expect(go.mock.calls).toEqual([[link, moved]]);
    for (const data of [{ type: 'volant-iframe-go', url: link, to: 'javascript:alert(1)' }, { type: 'volant-iframe-go', url: link, to: 'http://localhost:4000/page/' }, { type: 'volant-iframe-go', url: link }, { type: 'volant-iframe-go', url: 3, to: moved }]) expect(send(data)).toBe(false);
    expect(send({ type: 'volant-iframe-go', url: link, to: moved }, {})).toBe(false);
    expect(go).toHaveBeenCalledTimes(1);
    expect(send({ type: 'volant-iframe-step', url: link, step: 'back' })).toBe(true);
    for (const data of [{ type: 'volant-iframe-step', url: link, step: 'home' }, { type: 'volant-iframe-step', step: 'back' }]) expect(send(data)).toBe(false);
    expect(step.mock.calls).toEqual([[link, 'back']]);
  });
  it('takes each report as the page posts it, and refuses a placement without its layers', () => {
    const app = {};
    const show = vi.fn(), reconcile = vi.fn(), title = vi.fn(), leave = vi.fn();
    const controller = new IframeHostController({ origin: 'http://localhost:4000', appWindow: () => app, now: () => 0, show, reconcile, title, leave, viewport: () => ({ width: 1920, height: 1080 }), tell: vi.fn(), moved: () => null, history: () => null, step: vi.fn(), go: () => false });
    controller.allow();
    const send = (data: unknown) => controller.message({ source: app, origin: 'http://localhost:4000', data });
    const epoch = '6f1c2d4e-8a9b-4c3d-9e2f-1a2b3c4d5e6f';
    const tabs = ['https://github.com/o/r/issues/1', 'https://github.com/o/r/pull/99'];
    expect(send({ type: 'volant-iframe', epoch, seq: 1, title: 'Volant Code', item: 1, tabs })).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(1, tabs, []);
    expect(show).toHaveBeenLastCalledWith(null);
    expect(send({ type: 'volant-iframe', epoch, seq: 2, title: 'Volant Code', item: 1, tabs, url: tabs[1], left: 1000, top: 120, width: 900, height: 880, holes: [], dim: 0, modal: false })).toBe(true);
    expect(show).toHaveBeenLastCalledWith({ url: tabs[1], left: 1000, top: 120, width: 900, height: 880, holes: [], dim: 0, modal: false });
    // A placement without the layers over it would draw the website over the page's menus and dialogs: the host shows nothing.
    expect(send({ type: 'volant-iframe', epoch, seq: 3, title: 'Volant Code', item: 1, tabs, url: tabs[1], left: 1000, top: 120, width: 900, height: 880 })).toBe(false);
    expect(show).toHaveBeenLastCalledWith(null);
    expect(send({ type: 'volant-iframe', epoch, seq: 4, title: '(2) Volant Code', item: 1, tabs, url: tabs[1], left: 1000, top: 120, width: 900, height: 880, holes: [{ left: 700, top: 300, width: 600, height: 400, radius: 8 }], dim: 0.4, modal: true })).toBe(true);
    expect(show).toHaveBeenLastCalledWith({ url: tabs[1], left: 1000, top: 120, width: 900, height: 880, holes: [{ left: 700, top: 300, width: 600, height: 400, radius: 8 }], dim: 0.4, modal: true });
    expect(title).toHaveBeenLastCalledWith('(2) Volant Code');
    expect(send({ type: 'volant-iframe', epoch, seq: 5, title: 'Volant Code', item: null, tabs: [] })).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(null, [], []);
    expect(send({ type: 'volant-iframe-disabled' })).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
  });
  it('passes on the work items kept, and tells where the frames are of one that shows again', () => {
    const app = {};
    const link = 'https://git.acme.example/acme/rocket/issues/18', unopened = 'https://docs.contoso.example/launch';
    const history = new FrameHistory();
    const reconcile = vi.fn((item: number | null, _urls: string[], _keep: readonly number[]) => item === 1), tell = vi.fn();
    const controller = new IframeHostController({ origin: 'http://localhost:4000', appWindow: () => app, now: () => 0, show: vi.fn(), reconcile, tell, title: vi.fn(), leave: vi.fn(), viewport: () => ({ width: 900, height: 700 }), moved: () => null, history: (url) => (url === link ? history : null), step: vi.fn(), go: () => false });
    controller.allow();
    history.event(`${link}/edit`, { type: 'shows', adds: false });
    const send = (seq: number, item: number, keep?: unknown) => controller.message({ source: app, origin: 'http://localhost:4000', data: { type: 'volant-iframe', epoch: 'first', seq, title: '', item, tabs: [link, unopened], keep } });
    expect(send(1, 2, [1, 'x', 1.5])).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(2, [link, unopened], [1]);
    expect(tell).not.toHaveBeenCalled();
    expect(send(2, 1, 'x')).toBe(true);
    expect(reconcile).toHaveBeenLastCalledWith(1, [link, unopened], []);
    expect(tell.mock.calls).toEqual([[{ type: 'volant-iframe-location', url: link, item: 1, at: `${link}/edit`, refused: false, back: false, forward: false, loading: false }]]);
  });
});
