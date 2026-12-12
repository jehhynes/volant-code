import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { Markup, renderMarkdown, renderReply } from '../../markdown/markdown.js';
import { modalLayers } from '../../shell/layers.js';
import { lightbox, pictureGroup } from '../lightbox.js';
import type { Lightbox } from '../lightbox.js';

describe("a reply's lightbox", () => {
  let root: HTMLElement;
  let page: HTMLElement;
  let host: HTMLElement;
  let phone: boolean;
  let openFile: ReturnType<typeof vi.fn<(target: string) => void>>;
  let box: Lightbox;
  let ending: AbortController;
  let layers: ReturnType<typeof modalLayers>;

  /** Draws replies as the timeline does, their pictures under `/raw` but `denied.png`, each reply's thumbnails returned. */
  const draw = (...texts: string[]): HTMLImageElement[][] => {
    page.innerHTML = `<ol class="timeline">${texts.map((text, index) => `<li class="reply" data-id="r${index}"><div class="body">${Markup.html(renderReply(text, 'here', (src) => (src === 'denied.png' ? null : `/raw?path=${src}`)))}</div></li>`).join('')}</ol>`;

    return [...page.querySelectorAll('li.reply')].map((reply) => [...reply.querySelectorAll<HTMLImageElement>('img[data-action="picture"]')]);
  };
  const shown = () => host.querySelector<HTMLElement>('.lightbox');
  const count = () => shown()!.querySelector('.lightbox-count')!.textContent;
  const caption = () => shown()!.querySelector('.lightbox-caption')!.textContent;
  const button = (selector: string) => shown()!.querySelector<HTMLButtonElement>(selector)!;
  const key = (name: string, on: Element = document.activeElement ?? document.body) => act(() => void on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  const press = (on: Element) => act(() => (on as HTMLElement).click());
  const pointer = (type: string, x: number, y: number) =>
    act(() => void shown()!.querySelector('.lightbox-stage')!.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, isPrimary: true, bubbles: true })));
  /** A finger's drag on the stage from (100, 300) by `dx`, `dy`, in steps, then lifted; the click a lift makes goes to the stage. */
  const drag = async (dx: number, dy: number) => {
    await pointer('pointerdown', 100, 300);

    for (const part of [0.25, 0.5, 1]) {
      await pointer('pointermove', 100 + dx * part, 300 + dy * part);
    }

    await pointer('pointerup', 100 + dx, 300 + dy);
    await press(shown()?.querySelector('.lightbox-stage') ?? document.body);
  };

  beforeEach(() => {
    root = document.createElement('div');
    page = document.createElement('div');
    host = document.createElement('div');
    root.append(page, host);
    document.body.replaceChildren(root);
    phone = false;
    openFile = vi.fn<(target: string) => void>();
    ending = new AbortController();
    layers = modalLayers(root);
    box = lightbox({ host, layers, openFile, phone: () => phone, signal: ending.signal });
  });

  afterEach(() => {
    ending.abort();
    layers.close();
  });

  it("opens over the page at the thumbnail pressed, steps through only that reply's pictures that show, and leaves a broken one out", async () => {
    const [first, second] = draw('![Light](l.png) ![Dark](d.png) ![Denied](denied.png) ![Contrast](c.png) ![Fails](f.png)', '![Other](o.png)');

    // One the page could not load, as `watchPictures` marks it.
    first![3]!.parentElement!.classList.add('broken');
    expect(pictureGroup(first![1]!).map((img) => img.alt)).toEqual(['Light', 'Dark', 'Contrast']);

    first![1]!.focus();
    await act(() => box.open(first![1]!));
    expect(shown()!.getAttribute('role')).toBe('dialog');
    expect(shown()!.getAttribute('aria-modal')).toBe('true');
    expect(count()).toBe('2 of 3');
    expect(caption()).toBe('Dark');
    expect(shown()!.querySelector<HTMLImageElement>('.lightbox-slide:not([aria-hidden]) img')!.getAttribute('src')).toBe('/raw?path=d.png');
    expect([...shown()!.querySelectorAll('.lightbox-dots > i')].map((dot) => dot.className)).toEqual(['', 'on', '']);
    // The page under it is inert, and the focus is on Close.
    expect(page.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(button('.close'));
    expect(second).toHaveLength(1);
  });

  it('steps with the arrows and the Left and Right keys, stopping at each end, where the arrow is disabled', async () => {
    const [pictures] = draw('![A](a.png) ![B](b.png) ![C](c.png)');

    await act(() => box.open(pictures![0]!));
    expect(button('.prev').disabled).toBe(true);
    await key('ArrowLeft');
    expect(count()).toBe('1 of 3');
    await key('ArrowRight');
    expect([count(), caption()]).toEqual(['2 of 3', 'B']);
    await press(button('.next'));
    expect(count()).toBe('3 of 3');
    expect(button('.next').disabled).toBe(true);
    await key('ArrowRight');
    expect(count()).toBe('3 of 3');
    await press(button('.prev'));
    expect(count()).toBe('2 of 3');
    // The strip shows the picture stepped to.
    expect(shown()!.querySelector<HTMLElement>('.lightbox-track')!.style.transform).toBe('translateX(calc(-100% + 0px))');
  });

  it('closes on Escape, Close or a press on the backdrop, not on the picture, the caption or a button, and gives the focus back to the thumbnail', async () => {
    const [pictures] = draw('![A](a.png) ![B](b.png)');
    const open = async () => {
      pictures![1]!.focus();
      await act(() => box.open(pictures![1]!));
      expect(shown()).not.toBeNull();
    };

    await open();
    await key('Escape');
    expect(shown()).toBeNull();
    expect(page.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(pictures![1]);

    await open();
    await press(button('.close'));
    expect(shown()).toBeNull();
    expect(document.activeElement).toBe(pictures![1]);

    await open();

    for (const kept of ['.lightbox-slide:not([aria-hidden]) img', '.lightbox-caption', '.prev']) {
      await press(shown()!.querySelector(kept)!);
      expect(shown(), kept).not.toBeNull();
    }

    await press(shown()!.querySelector('.lightbox-stage')!);
    expect(shown()).toBeNull();
    await open();
    await press(shown()!.querySelector('.lightbox-bar')!);
    expect(shown()).toBeNull();
  });

  it('hides the count, the arrows and the dots for a reply with one picture', async () => {
    const [pictures] = draw('Only ![One](one.png) here.');

    await act(() => box.open(pictures![0]!));
    expect(shown()!.classList.contains('single')).toBe(true);
    expect(count()).toBe('');
    expect(caption()).toBe('One');
    expect([button('.prev').disabled, button('.next').disabled]).toEqual([true, true]);
  });

  it("opens the picture shown in a file tab as the reply's link to it opens it, closing the lightbox", async () => {
    const [pictures] = draw('![A](./.wip/shots/a.png) ![B](file:///D:/shots/b%20c.png)');

    await act(() => box.open(pictures![1]!));
    await press(button('.open'));
    expect(shown()).toBeNull();
    expect(openFile.mock.calls).toEqual([['file:///D:/shots/b%20c.png']]);
    // The target is the one a link to the same picture names.
    page.innerHTML = Markup.html(renderReply('[b](file:///D:/shots/b%20c.png)'));
    expect(page.querySelector<HTMLElement>('a.path-link')!.dataset['target']).toBe('file:///D:/shots/b%20c.png');
  });

  it('leaves out a picture in a closed fold', async () => {
    const [pictures] = draw('![A](a.png)\n\n<details>\n<summary>More</summary>\n\n![Hidden](h.png)\n\n</details>');

    expect(pictures!.map((img) => img.alt)).toEqual(['A', 'Hidden']);
    expect(pictureGroup(pictures![0]!).map((img) => img.alt)).toEqual(['A']);
    page.querySelector('details')!.open = true;
    expect(pictureGroup(pictures![0]!).map((img) => img.alt)).toEqual(['A', 'Hidden']);
  });

  describe('on a phone', () => {
    beforeEach(() => {
      phone = true;
    });

    it('steps by a swipe past 50 px, and a shorter one, or one past an end, springs back', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png) ![C](c.png)');

      await act(() => box.open(pictures![0]!));
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 70, 302);
      // The strip follows the finger, the next picture sliding in.
      expect(shown()!.classList.contains('dragging')).toBe(true);
      expect(shown()!.querySelector<HTMLElement>('.lightbox-track')!.style.transform).toBe('translateX(calc(0% + -30px))');
      await pointer('pointerup', 70, 302);
      expect(count()).toBe('1 of 3');
      expect(shown()!.classList.contains('dragging')).toBe(false);

      await drag(-80, 5);
      expect(shown()).not.toBeNull();
      expect(count()).toBe('2 of 3');
      await drag(80, -5);
      expect(count()).toBe('1 of 3');
      // Past the first picture the strip moves a third as far and steps nowhere.
      await drag(150, 0);
      expect(count()).toBe('1 of 3');
    });

    it('closes on a pull down past 90 px, the picture following the finger and the bars fading, and springs back from a shorter one', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png)');

      pictures![0]!.focus();
      await act(() => box.open(pictures![0]!));
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 102, 360);
      const picture = shown()!.querySelector<HTMLImageElement>('.lightbox-slide:not([aria-hidden]) img')!;

      expect(picture.style.transform).toBe('translateY(60px) scale(0.97)');
      expect(shown()!.style.getPropertyValue('--vc-lightbox-pull')).toBe('0.2');
      await pointer('pointerup', 102, 360);
      expect(shown()).not.toBeNull();
      expect(picture.style.transform).toBe('');

      await drag(0, 120);
      expect(shown()).toBeNull();
      expect(document.activeElement).toBe(pictures![0]);
    });

    it('holds the pointer only once a press becomes a gesture, so a click on the picture stays on it', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png)');
      const held: number[] = [];

      await act(() => box.open(pictures![0]!));
      const stage = shown()!.querySelector<HTMLElement>('.lightbox-stage')!;

      stage.setPointerCapture = (id: number) => void held.push(id);
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 103, 301);
      await pointer('pointerup', 103, 301);
      expect(held).toEqual([]);
      await press(shown()!.querySelector('.lightbox-slide:not([aria-hidden]) img')!);
      expect(shown()).not.toBeNull();
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 60, 300);
      expect(held).toEqual([1]);
      await pointer('pointerup', 60, 300);
    });

    it('takes no gesture on a desktop', async () => {
      phone = false;
      const [pictures] = draw('![A](a.png) ![B](b.png)');

      await act(() => box.open(pictures![0]!));
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 20, 300);
      await pointer('pointerup', 20, 300);
      expect(count()).toBe('1 of 2');
      expect(shown()!.classList.contains('dragging')).toBe(false);
    });
  });

  /** A pointer event of `type` on the stage, by finger `id`, of `pointerType`. */
  const finger = (type: string, id: number, x: number, y: number, pointerType = 'touch') =>
    act(() => void shown()!.querySelector('.lightbox-stage')!.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: id, isPrimary: id === 1, pointerType, bubbles: true })));
  const zoom = () => shown()!.querySelector('.lightbox-zoom')!.textContent;
  const transform = () => shown()!.querySelector<HTMLImageElement>('.lightbox-slide:not([aria-hidden]) img')!.style.transform;

  it("opens a Markdown document's pictures, stepping through the document's, with no Open in tab, and a file's picture alone", async () => {
    page.innerHTML = `<div class="artifact-doc md-doc body">${Markup.html(renderMarkdown('![A](a.png)\n\n[![Linked](l.png)](l.md)\n\n![B](b.png)', (src) => `/doc/${src}`))}</div><img class="media" alt="shot.png" src="/raw/shot.png" data-action="view-picture">`;
    const pictures = [...page.querySelectorAll<HTMLImageElement>('.md-doc img[data-action="picture"]')];

    // A picture inside a link stays the link's.
    expect(pictures.map((img) => img.alt)).toEqual(['A', 'B']);
    await act(() => box.open(pictures[1]!));
    expect(count()).toBe('2 of 2');
    expect(shown()!.querySelector('.open')).toBeNull();
    await key('Escape');

    await act(() => box.openOne(page.querySelector<HTMLImageElement>('img.media')!));
    expect(shown()!.classList.contains('single')).toBe(true);
    expect(caption()).toBe('shot.png');
    expect(shown()!.querySelector('.open')).toBeNull();
  });

  it('zooms by + and -, and the buttons, back to fit by 0 or Fit, shows the zoom, and while zoomed takes the arrows to pan, not to step', async () => {
    const [pictures] = draw('![A](a.png) ![B](b.png)');

    await act(() => box.open(pictures![0]!));
    expect(zoom()).toBe('');
    expect(button('.zoom-out').disabled).toBe(true);
    await key('+');
    expect(zoom()).toBe('150%');
    expect(shown()!.classList.contains('zoomed')).toBe(true);
    await key('ArrowRight');
    expect(count()).toBe('1 of 2');
    await press(button('.zoom-in'));
    expect(zoom()).toBe('225%');
    await key('-');
    expect(zoom()).toBe('150%');
    await key('0');
    expect(zoom()).toBe('');
    expect(transform()).toBe('');
    await press(button('.zoom-in'));
    await press(button('.zoom-fit'));
    expect(zoom()).toBe('');
    // At fit the arrows step again, and a step opens the next picture at fit.
    await key('+');
    await key('0');
    await key('ArrowRight');
    expect(count()).toBe('2 of 2');
    await key('+');
    await key('ArrowLeft');
    expect(count()).toBe('2 of 2');
    await key('0');
    await key('ArrowLeft');
    expect(count()).toBe('1 of 2');
    expect(zoom()).toBe('');
  });

  it('zooms in at a double tap on the picture and back to fit at the next, and not at a double tap beside it', async () => {
    const [pictures] = draw('![A](a.png)');

    await act(() => box.open(pictures![0]!));
    const img = shown()!.querySelector<HTMLImageElement>('.lightbox-slide img')!;
    const tap = async (on: Element) => {
      for (const type of ['pointerdown', 'pointerup']) await act(() => void on.dispatchEvent(new PointerEvent(type, { clientX: 100, clientY: 100, pointerId: 5, isPrimary: true, pointerType: 'touch', bubbles: true })));
    };

    await tap(img);
    expect(zoom()).toBe('');
    await tap(img);
    expect(zoom()).toBe('250%');
    // The double click the browser makes from a finger's taps is not a second toggle.
    await act(() => void img.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(zoom()).toBe('250%');
    await tap(img);
    await tap(img);
    expect(zoom()).toBe('');
    await tap(shown()!.querySelector('.lightbox-stage')!);
    await tap(shown()!.querySelector('.lightbox-stage')!);
    expect(zoom()).toBe('');
  });

  it("zooms at a mouse's double click on the picture", async () => {
    const [pictures] = draw('![A](a.png)');

    await act(() => box.open(pictures![0]!));
    const img = shown()!.querySelector<HTMLImageElement>('.lightbox-slide img')!;

    for (const type of ['pointerdown', 'pointerup']) await act(() => void img.dispatchEvent(new PointerEvent(type, { clientX: 100, clientY: 100, pointerId: 1, isPrimary: true, pointerType: 'mouse', bubbles: true })));
    await act(() => void img.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(zoom()).toBe('250%');
  });

  it('takes no gesture from a press on an arrow, and disables the arrows while zoomed, so a click on one neither steps nor closes', async () => {
    const [pictures] = draw('![A](a.png) ![B](b.png)');

    await act(() => box.open(pictures![0]!));
    await key('+');
    expect(button('.next').disabled).toBe(true);
    await act(() => void button('.next').dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, bubbles: true })));
    await act(() => void button('.next').dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, bubbles: true })));
    await press(button('.next'));
    expect(shown()).not.toBeNull();
    expect(count()).toBe('1 of 2');
  });

  it('takes a drag and then one tap as no double tap', async () => {
    const [pictures] = draw('![A](a.png)');

    await act(() => box.open(pictures![0]!));
    const img = shown()!.querySelector<HTMLImageElement>('.lightbox-slide img')!;
    const on = (type: string, x: number) => act(() => void img.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 100, pointerId: 7, isPrimary: true, pointerType: 'touch', bubbles: true })));

    await on('pointerdown', 250);
    await on('pointermove', 100);
    await on('pointerup', 100);
    await on('pointerdown', 100);
    await on('pointerup', 100);
    expect(zoom()).toBe('');
  });

  it('returns to fit on a resize and drops the pan under way, the finger still down moving nothing until it lifts', async () => {
    const [pictures] = draw('![A](a.png)');

    await act(() => box.open(pictures![0]!));
    await key('+');
    await finger('pointerdown', 1, 100, 100, 'mouse');
    await act(() => void window.dispatchEvent(new Event('resize')));
    expect(zoom()).toBe('');
    await finger('pointermove', 1, 160, 100, 'mouse');
    expect(zoom()).toBe('');
    expect(transform()).toBe('');
    await finger('pointerup', 1, 160, 100, 'mouse');
  });

  it("never pairs a mouse press with a finger as a pinch, and closes on a click beside the picture after one on it", async () => {
    const [pictures] = draw('![A](a.png)');

    await act(() => box.open(pictures![0]!));
    const img = shown()!.querySelector<HTMLImageElement>('.lightbox-slide img')!;

    // A mouse press on the fitted picture, released over the bar, then one finger's drag: no pinch.
    await act(() => void img.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, pointerId: 1, isPrimary: true, pointerType: 'mouse', button: 0, bubbles: true })));
    await finger('pointerdown', 2, 200, 100);
    await finger('pointermove', 2, 300, 100);
    await finger('pointerup', 2, 300, 100);
    expect(zoom()).toBe('');
    expect(transform()).toBe('');

    await press(img);
    expect(shown()).not.toBeNull();
    await press(shown()!.querySelector('.lightbox-bar')!);
    expect(shown()).toBeNull();
  });

  describe('on a phone, zoomed or pinching', () => {
    beforeEach(() => {
      phone = true;
    });

    it('takes a second finger as a pinch, ending a swipe under way, and the pinch neither steps nor closes', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png)');

      await act(() => box.open(pictures![0]!));
      await finger('pointerdown', 1, 100, 300);
      await finger('pointermove', 1, 40, 300);
      expect(shown()!.querySelector<HTMLElement>('.lightbox-track')!.style.transform).toContain('-60px');
      await finger('pointerdown', 2, 200, 300);
      expect(shown()!.querySelector<HTMLElement>('.lightbox-track')!.style.transform).toBe('translateX(calc(0% + 0px))');
      // The fingers spread to twice as far apart: twice fit.
      await finger('pointermove', 1, -40, 300);
      await finger('pointermove', 2, 280, 300);
      expect(zoom()).toBe('200%');
      await finger('pointerup', 2, 280, 300);
      // The finger left after the pinch pans nothing and swipes nothing.
      await finger('pointermove', 1, -200, 300);
      await finger('pointerup', 1, -200, 300);
      await press(shown()!.querySelector('.lightbox-stage')!);
      expect(shown()).not.toBeNull();
      expect(count()).toBe('1 of 2');
      expect(zoom()).toBe('200%');
    });

    it('springs back to fit from a pinch below it, without closing', async () => {
      const [pictures] = draw('![A](a.png)');

      await act(() => box.open(pictures![0]!));
      await finger('pointerdown', 1, 100, 300);
      await finger('pointerdown', 2, 200, 300);
      await finger('pointermove', 1, 130, 300);
      await finger('pointermove', 2, 170, 300);
      expect(transform()).toContain('scale(0.8)');
      await finger('pointerup', 1, 130, 300);
      await finger('pointerup', 2, 170, 300);
      expect(shown()).not.toBeNull();
      expect(zoom()).toBe('');
      expect(transform()).toBe('');
    });

    it('takes a drag on a zoomed picture to pan it, not to step or to close', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png)');

      await act(() => box.open(pictures![0]!));
      await key('+');
      for (const [dx, dy] of [[-120, 0], [0, 200]] as const) {
        await finger('pointerdown', 1, 100, 300);
        await finger('pointermove', 1, 100 + dx, 300 + dy);
        await finger('pointerup', 1, 100 + dx, 300 + dy);
        await press(shown()!.querySelector('.lightbox-stage')!);
      }

      expect(shown()).not.toBeNull();
      expect(count()).toBe('1 of 2');
      expect(shown()!.querySelector<HTMLElement>('.lightbox-track')!.style.transform).toBe('translateX(calc(0% + 0px))');
    });
  });

  it('closes when the page ends', async () => {
    const [pictures] = draw('![A](a.png)');

    await act(() => box.open(pictures![0]!));
    ending.abort();
    expect(host.childElementCount).toBe(0);
  });
});

describe("a reply's thumbnails and lightbox, as styled", () => {
  const css = PAGE_ASSETS['page.css']!.body.toString();
  const block = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);

    expect(at, selector).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('\n', at));
  };

  it('lays a row of thumbnails side by side, wrapping, 8 px apart', () => {
    expect(block('.reply .body p.pictures')).toContain('display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--vc-space) * 2);');
  });

  // The tile's size and how a picture sizes in it are measured in a real browser (pictureSize.int.test.ts).
  it('draws a thumbnail tile on the code block fill', () => {
    expect(block('.reply .body .picture:not(.broken)')).toContain('background: var(--vc-code-block);');
  });

  it('marks a thumbnail button with a zoom-in cursor, a hover border and shadow, a focus outline and a press', () => {
    expect(block('.reply .body .picture.thumb:not(.broken)')).toContain('cursor: zoom-in;');
    expect(css).toMatch(/&:hover \{ border-color: var\(--vc-muted\); box-shadow: var\(--vc-shadow-popover\);/);
    expect(css).toMatch(/&:has\(> img:focus-visible\) \{ outline: 2px solid var\(--vc-focus\);/);
    expect(css).toContain('&:active { transform: scale(0.985); }');
  });

  it("puts the lightbox at the dialogs' layer, darker on a phone, where it has no arrows", () => {
    expect(block('.lightbox')).toContain('z-index: var(--vc-z-dialog);');
    expect(block('.lightbox')).toContain('--vc-lightbox-dim: 0.9;');
    expect(block(':where(html.phone) .lightbox')).toContain('--vc-lightbox-dim: 0.97;');
    expect(css).toMatch(/:where\(html\.phone\) \.lightbox \{[^]*?& \.lightbox-nav \{ display: none; \}/);
  });
});
