import { describe, expect, it, vi } from 'vitest';
import { IframeFrames, holesClip } from '../iframeFrames.js';
describe('iframe document lifecycle', () => {
  it('assigns the website URL before attaching a sandboxed frame', () => {
    const host = document.createElement('div');
    const append = vi.spyOn(host, 'append').mockImplementation((frame) => {
      expect((frame as HTMLIFrameElement).getAttribute('src')).toBe('https://github.com/o/r/issues/1');
      expect((frame as HTMLIFrameElement).getAttribute('sandbox')).not.toContain('allow-top-navigation');
    });
    const pool = new IframeFrames(host, async () => undefined);
    pool.reconcile(1, ['https://github.com/o/r/issues/1'], []);
    pool.show({ url: 'https://github.com/o/r/issues/1', left: 0, top: 0, width: 500, height: 400, holes: [], dim: 0, modal: false });
    expect(append).toHaveBeenCalledTimes(1);
  });
  it('creates lazily, hides attached inactive documents, preserves navigation, and disposes closed or old work item frames', () => {
    const host = document.createElement('div'); document.body.append(host);
    const pool = new IframeFrames(host, async () => undefined);
    const a = 'https://github.com/o/r/issues/1', b = 'https://github.com/o/r/pull/2';
    const view = (url: string) => ({ url, left: 10, top: 20, width: 500, height: 400, holes: [], dim: 0, modal: false });
    pool.reconcile(1, [a, b], []); expect(pool.frames.size).toBe(0);
    pool.show(view(a)); const first = pool.frames.get(a)!;
    first.src = 'https://github.com/o/r/issues/8'; pool.show(view(b)); const second = pool.frames.get(b)!;
    expect(first.isConnected).toBe(true); expect(first.hidden).toBe(false); expect(first.style.visibility).toBe('hidden'); expect(second.style.visibility).toBe('visible');
    expect(first.hasAttribute('inert')).toBe(true); expect(first.getAttribute('aria-hidden')).toBe('true'); expect(second.hasAttribute('inert')).toBe(false);
    pool.show(view(a)); expect(first.src).toBe('https://github.com/o/r/issues/8'); expect(second.style.visibility).toBe('hidden'); expect(first.style.visibility).toBe('visible'); expect(first.hasAttribute('inert')).toBe(false); expect(first.hasAttribute('aria-hidden')).toBe(false);
    pool.show(null); expect(first.hidden).toBe(false); expect(first.style.visibility).toBe('hidden'); expect(first.hasAttribute('inert')).toBe(true); expect(pool.frames.size).toBe(2);
    expect(first.getAttribute('sandbox')).not.toContain('allow-top-navigation');
    pool.reconcile(1, [b], []); expect(first.isConnected).toBe(false); expect(second.isConnected).toBe(true);
    pool.show(view(a)); expect(pool.frames.size).toBe(1);
    pool.reconcile(2, [b], []); expect(second.isConnected).toBe(false);
    pool.show(view(b)); expect(pool.frames.get(b)).not.toBe(second);
    pool.reconcile(null, [], []); host.remove();
  });
  it("cuts the page's layers out of the shown frame, and under a modal darkens it and passes the pointer to the page", () => {
    const host = document.createElement('div'); document.body.append(host);
    const pool = new IframeFrames(host, async () => undefined);
    const a = 'https://github.com/o/r/issues/1', b = 'https://github.com/o/r/pull/2';
    pool.reconcile(1, [a, b], []);
    const base = { left: 100, top: 50, width: 600, height: 400 };
    pool.show({ url: a, ...base, holes: [{ left: 400, top: 40, width: 200, height: 100, radius: 0 }], dim: 0, modal: false });
    const frame = pool.frames.get(a)!;
    expect(frame.style.clipPath).toBe('path(evenodd, "M0 0H600V400H0Z M300 0H500V90H300Z")');
    expect(frame.style.filter).toBe(''); expect(frame.style.pointerEvents).toBe(''); expect(frame.hasAttribute('inert')).toBe(false);
    pool.show({ url: a, ...base, holes: [{ left: 250, top: 150, width: 300, height: 200, radius: 6 }], dim: 0.4, modal: true });
    expect(frame.style.clipPath).toBe('path(evenodd, "M0 0H600V400H0Z M156 100H444A6 6 0 0 1 450 106V294A6 6 0 0 1 444 300H156A6 6 0 0 1 150 294V106A6 6 0 0 1 156 100Z")');
    expect(frame.style.filter).toBe('brightness(0.6)'); expect(frame.style.pointerEvents).toBe('none'); expect(frame.hasAttribute('inert')).toBe(true);
    // The modal closes: the frame takes the pointer and focus again, whole.
    pool.show({ url: a, ...base, holes: [], dim: 0, modal: false });
    expect(frame.style.clipPath).toBe(''); expect(frame.style.filter).toBe(''); expect(frame.style.pointerEvents).toBe(''); expect(frame.hasAttribute('inert')).toBe(false);
    // Another tab shown: the hidden frame keeps no cut and stays inert.
    pool.show({ url: a, ...base, holes: [{ left: 400, top: 40, width: 200, height: 100, radius: 0 }], dim: 0.4, modal: true });
    pool.show({ url: b, ...base, holes: [], dim: 0, modal: false });
    expect(frame.style.clipPath).toBe(''); expect(frame.style.filter).toBe(''); expect(frame.style.pointerEvents).toBe(''); expect(frame.hasAttribute('inert')).toBe(true);
    pool.reconcile(null, [], []); host.remove();
  });
});
describe("a link tab's frame location", () => {
  it('keeps the frames of the work items the page names, apart by work item, and follows their navigation while hidden', () => {
    const host = document.createElement('div'); document.body.append(host);
    const pool = new IframeFrames(host, async () => undefined);
    const link = 'https://git.acme.example/o/r/issues/18';
    const view = { url: link, left: 0, top: 0, width: 500, height: 400, holes: [], dim: 0, modal: false };
    pool.reconcile(1, [link], []); pool.show(view); pool.starting(7, link); pool.moved(7, link, { type: 'shows', adds: false });
    const first = pool.frames.get(link)!;
    // While another work item opens, the page reports none.
    expect(pool.reconcile(null, [], [1])).toBe(false);
    expect([first.isConnected, first.style.visibility, first.hasAttribute('inert')]).toEqual([true, 'hidden', true]);
    // The next work item has the same link, in a frame of its own.
    expect(pool.reconcile(2, [link], [1])).toBe(false); pool.show(view); pool.starting(8, link);
    const second = pool.frames.get(link)!;
    expect(second).not.toBe(first);
    expect([first.style.visibility, second.style.visibility]).toEqual(['hidden', 'visible']);
    expect(pool.moved(7, `${link}/edit`, { type: 'shows', adds: true })).toBeNull();
    expect(pool.moved(8, link, { type: 'shows', adds: false })).toBe(link);
    expect(pool.history(link)?.place()?.at).toBe(link);
    expect(pool.reconcile(1, [link], [2])).toBe(true); pool.show(view);
    expect([pool.frames.get(link), pool.history(link)?.place()?.at, first.style.visibility, second.isConnected]).toEqual([first, `${link}/edit`, 'visible', true]);
    // One the page names no more goes, and so does a pool ticket's.
    pool.reconcile(1, [link], []);
    expect([first.isConnected, second.isConnected]).toEqual([true, false]);
    pool.reconcile(null, [link], []); pool.show(view);
    const ticket = pool.frames.get(link)!;
    pool.reconcile(2, [link], []);
    expect([first.isConnected, ticket.isConnected]).toEqual([false, false]);
    host.remove();
  });
  it("names a link tab's frame by the ID its first navigation, to its link, had, and loads a page in place of its frame's", () => {
    const host = document.createElement('div'); document.body.append(host);
    const pool = new IframeFrames(host, async () => undefined);
    const a = 'https://git.acme.example/o/r/issues/18', b = 'https://Docs.contoso.example:443/start';
    const view = (url: string) => ({ url, left: 0, top: 0, width: 500, height: 400, holes: [], dim: 0, modal: false });
    pool.reconcile(1, [a, b], []); pool.show(view(a));
    // The page's own frame, and a navigation to a link whose frame is not made yet, name nothing.
    pool.starting(6, 'http://localhost:4000/page/'); pool.starting(9, 'https://docs.contoso.example/start');
    pool.starting(7, a);
    pool.show(view(b));
    // A frame keeps its first ID through its later navigations, and the browser gives the URL in its parsed form.
    pool.starting(7, 'https://docs.contoso.example/start'); pool.starting(8, 'https://docs.contoso.example/start'); pool.starting(10, 'https://docs.contoso.example/start');
    expect([pool.moved(7, 'https://moved.example/', { type: 'ends' }), pool.moved(8, 'https://moved.example/', { type: 'ends' }), pool.moved(6, 'https://moved.example/', { type: 'ends' }), pool.moved(9, 'https://moved.example/', { type: 'ends' }), pool.moved(10, 'https://moved.example/', { type: 'ends' })]).toEqual([a, b, null, null, null]);
    const replace = vi.fn();
    Object.defineProperty(pool.frames.get(a)!, 'contentWindow', { value: { location: { replace } } });
    expect(pool.go(a, 'https://git.acme.example/o/r/issues/27')).toBe(true);
    expect(replace.mock.calls).toEqual([['https://git.acme.example/o/r/issues/27']]);
    // A closed tab's frame is gone, and so are its events; opened again, its new frame takes the ID of its own first navigation.
    pool.reconcile(1, [b], []);
    expect(pool.moved(7, 'https://moved.example/', { type: 'ends' })).toBeNull();
    expect(pool.go(a, a)).toBe(false);
    pool.reconcile(1, [a, b], []); pool.show(view(a)); pool.starting(11, a);
    expect(pool.moved(11, 'https://moved.example/', { type: 'ends' })).toBe(a);
    pool.reconcile(null, [], []); host.remove();
  });
});
describe('page zoom', () => {
  it('places the zoomed frame and its cut in the lengths the browser multiplies by the zoom', () => {
    const host = document.createElement('div');
    const pool = new IframeFrames(host, async () => undefined);
    const url = 'https://git.acme.example/o/r/issues/18';
    const view = { url, left: 100, top: 50, width: 600, height: 400, holes: [{ left: 400, top: 40, width: 200, height: 100, radius: 0 }], dim: 0, modal: false };
    pool.reconcile(1, [url], []); pool.show({ ...view, zoom: 2 });
    const { style } = pool.frames.get(url)!;
    expect([style.getPropertyValue('zoom'), style.left, style.top, style.width, style.height]).toEqual(['2', '50px', '25px', '300px', '200px']);
    expect(style.clipPath).toBe('path(evenodd, "M0 0H300V200H0Z M150 0H250V45H150Z")');
    pool.show(view);
    expect([style.getPropertyValue('zoom'), style.left, style.width]).toEqual(['', '100px', '600px']);
  });
});
describe("a link tab's steps", () => {
  const link = 'https://git.acme.example/o/r/issues/18', next = 'https://git.acme.example/o/r/issues/27';
  /** A link tab whose frame showed its link, then `next`; `runs` false where the browser runs no script in it. */
  function shown(runs: boolean) {
    const host = document.createElement('div');
    const run = vi.fn(async () => { if (!runs) throw new Error('Frame with ID 7 is showing error page'); });
    const pool = new IframeFrames(host, run);
    pool.reconcile(1, [link], []); pool.show({ url: link, left: 0, top: 0, width: 500, height: 400, holes: [], dim: 0, modal: false });
    const replace = vi.fn();
    Object.defineProperty(pool.frames.get(link)!, 'contentWindow', { value: { location: { replace } } });
    pool.starting(7, link);
    const history = pool.history(link)!;
    history.event(link, { type: 'shows', adds: false }); history.event(next, { type: 'shows', adds: true });
    return { pool, run, replace, history };
  }
  it('loads the page before in place, and nothing past an end or for a tab without a frame', async () => {
    const { pool, replace } = shown(true);
    await pool.step(link, 'forward'); await pool.step('https://docs.contoso.example/', 'back');
    expect(replace).not.toHaveBeenCalled();
    await pool.step(link, 'back');
    expect(replace.mock.calls).toEqual([[link]]);
  });
  it('reloads and stops in the page, or from outside where the browser runs no script in it', async () => {
    const page = shown(true);
    await page.pool.step(link, 'reload'); await page.pool.step(link, 'stop');
    expect(page.run.mock.calls).toEqual([[7, 'reload'], [7, 'stop']]);
    expect(page.replace).not.toHaveBeenCalled();
    const failed = shown(false);
    await failed.pool.step(link, 'reload');
    failed.history.event(link, { type: 'begins' });
    await failed.pool.step(link, 'stop');
    expect(failed.replace.mock.calls).toEqual([[next], ['about:blank']]);
    expect(failed.history.place()).toMatchObject({ at: link, loading: false });
  });
});
describe('frame holes', () => {
  const hole = (left: number, top: number, width: number, height: number, radius = 0) => ({ left, top, width, height, radius });
  it('cuts nothing without a hole over the frame', () => {
    expect(holesClip(100, 50, 600, 400, [])).toBe('');
    expect(holesClip(100, 50, 600, 400, [hole(0, 0, 90, 40), hole(800, 50, 50, 50)])).toBe('');
  });
  it('cuts disjoint holes with their rounded corners, clipped to the frame', () => {
    expect(holesClip(0, 0, 600, 400, [hole(10, 10, 100, 50, 6), hole(300, 300, 400, 200)])).toBe(
      'path(evenodd, "M0 0H600V400H0Z M16 10H104A6 6 0 0 1 110 16V54A6 6 0 0 1 104 60H16A6 6 0 0 1 10 54V16A6 6 0 0 1 16 10Z M300 300H600V400H300Z")',
    );
    // A menu that runs past the frame's top keeps only its bottom corners round.
    expect(holesClip(200, 100, 800, 500, [hole(600, 80, 300, 200, 6)])).toBe('path(evenodd, "M0 0H800V500H0Z M400 0H700V174A6 6 0 0 1 694 180H406A6 6 0 0 1 400 174V0Z")');
    // A radius larger than half the box is held to it.
    expect(holesClip(0, 0, 600, 400, [hole(0, 0, 20, 10, 50)])).toContain('M5 0H15A5 5 0 0 1 20 5');
  });
  it('drops a hole inside another and splits overlapping ones, so even-odd filling never shows the frame inside a hole', () => {
    // A menu inside a dialog: one cut, the dialog's.
    expect(holesClip(0, 0, 600, 400, [hole(100, 100, 300, 200), hole(150, 150, 50, 50), hole(100, 100, 300, 200)])).toBe('path(evenodd, "M0 0H600V400H0Z M100 100H400V300H100Z")');
    // A small layer in a rounded dialog's corner is not inside its shape, so both are cut, square, as crossing boxes.
    expect(holesClip(0, 0, 600, 400, [hole(100, 100, 300, 200, 20), hole(100, 100, 4, 4)])).toBe('path(evenodd, "M0 0H600V400H0Z M100 100H400V104H100Z M100 104H400V300H100Z")');
    // A box that crosses none keeps its rounded corners beside two that cross.
    expect(holesClip(0, 0, 600, 400, [hole(0, 0, 100, 100), hole(50, 50, 100, 100), hole(400, 300, 100, 50, 4)])).toBe('path(evenodd, "M0 0H600V400H0Z M404 300H496A4 4 0 0 1 500 304V346A4 4 0 0 1 496 350H404A4 4 0 0 1 400 346V304A4 4 0 0 1 404 300Z M0 0H100V50H0Z M0 50H150V100H0Z M50 100H150V150H50Z")');
    // Two crossing boxes: disjoint rows covering their union.
    const clip = holesClip(0, 0, 600, 400, [hole(0, 0, 100, 100), hole(50, 50, 100, 100)]);
    expect(clip).toBe('path(evenodd, "M0 0H600V400H0Z M0 0H100V50H0Z M0 50H150V100H0Z M50 100H150V150H50Z")');
  });
});
